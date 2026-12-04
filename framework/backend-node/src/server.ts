import type { AddressInfo } from 'node:net';

import { serve } from '@hono/node-server';
import type { Hono } from 'hono';

import { createApp } from './app.ts';
import { type Env, loadConfig, type MonobaseConfig } from './config.ts';
import { createDb, type Db } from './db.ts';
import { verifyDatabase } from './migrations/check.ts';

export interface StartOptions {
  /** Defaults to `process.env`. */
  env?: Env;
  /** The project's local defaults, used when a variable is unset (see {@link loadConfig}). */
  defaults?: Env;
  /** Adds the project's own routes. */
  configure?: (app: Hono, context: { config: MonobaseConfig; db: Db }) => void;
  /** Stop cleanly on SIGINT and SIGTERM. Default true. */
  handleSignals?: boolean;
}

export interface RunningServer {
  config: MonobaseConfig;
  db: Db;
  app: Hono;
  /** The port actually listened on (useful with `BACKEND_PORT=0`). */
  port: number;
  /** Stops accepting requests, then closes the database pool. */
  close(): Promise<void>;
}

/**
 * Starts a Monobase backend: reads the configuration, checks the database is up to date (it never migrates,
 * see docs/migrations.md), then listens. Rejects without listening if the check fails.
 */
export async function start(options: StartOptions = {}): Promise<RunningServer> {
  const config = loadConfig(options.env ?? process.env, options.defaults);
  const db = createDb(config.db);

  try {
    const applied = await verifyDatabase(db.sql, config.db.location, config.environment);
    log(`database is up to date (${applied} migrations applied)`);
  } catch (e) {
    await db.close();
    throw e;
  }

  const app = createApp(db);
  options.configure?.(app, { config, db });

  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port: config.port }, () => resolve(s));
    s.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  log(`listening on port ${port}`);

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> =>
    (closing ??= new Promise<void>((resolve) => server.close(() => resolve())).then(() => db.close()));

  if (options.handleSignals ?? true) {
    const stop = (signal: string) => {
      log(`${signal} received, stopping`);
      close().then(
        () => process.exit(0),
        (e: unknown) => {
          console.error(e);
          process.exit(1);
        },
      );
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }

  return { config, db, app, port, close };
}

function log(message: string): void {
  console.log(`Monobase: ${message}`);
}
