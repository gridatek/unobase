import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { serve } from '@hono/node-server';
import type { Hono } from 'hono';

import { createApp } from './app.ts';
import { type Env, loadConfig, type UnobaseConfig } from './config.ts';
import type { UnobaseEnv } from './context.ts';
import { createDb, type Db } from './db.ts';
import { createMailer, type Mailer, SEND_EMAIL, sendEmailHandler } from './email/mailer.ts';
import { JobWorker } from './jobs/worker.ts';
import { verifyDatabase } from './migrations/check.ts';
import type { RealtimeHub } from './realtime/hub.ts';
import { compareRoutes, loadProjectSpec } from './openapi/project.ts';
import { fixedSpec } from './openapi/routes.ts';
import type { LiveHub } from './realtime/live.ts';
import { createFileStore, createPublicFileStore, type FileStore } from './storage/store.ts';

export interface StartOptions {
  /** Defaults to `process.env`. */
  env?: Env;
  /** The project's local defaults, used when a variable is unset (see {@link loadConfig}). */
  defaults?: Env;
  /** Adds the project's own routes, and its job handlers (`jobs.handle`, docs/jobs.md). */
  configure?: (
    app: Hono<UnobaseEnv>,
    context: { config: UnobaseConfig; db: Db; store: FileStore; jobs: JobWorker; mailer: Mailer },
  ) => void;
  /** Stop cleanly on SIGINT and SIGTERM. Default true. */
  handleSignals?: boolean;
}

export interface RunningServer {
  config: UnobaseConfig;
  db: Db;
  app: Hono<UnobaseEnv>;
  store: FileStore;
  /** Realtime events of this instance (docs/realtime.md). */
  realtime: RealtimeHub;
  /** Live channels of this instance (docs/realtime.md). */
  live: LiveHub;
  /** Background jobs run by this instance (docs/jobs.md). */
  jobs: JobWorker;
  /** Sends the `send_email` jobs (docs/email.md). */
  mailer: Mailer;
  /** The port actually listened on (useful with `UB_BACKEND_PORT=0`). */
  port: number;
  /** Stops accepting requests, then closes the database pool. */
  close(): Promise<void>;
}

/**
 * Starts a Unobase backend: reads the configuration, checks the database is up to date (it never migrates,
 * see docs/migrations.md), then listens. Rejects without listening if the check fails.
 */
export async function start(options: StartOptions = {}): Promise<RunningServer> {
  const config = loadConfig(options.env ?? process.env, options.defaults);
  const db = createDb(config.db);
  log(`dev mode = ${config.devMode ? 'on' : 'off'}, environment = ${config.environment}`);

  try {
    const applied = await verifyDatabase(db.sql, config.db.location, config.environment);
    log(`database is up to date (${applied} migrations applied)`);
  } catch (e) {
    await db.close();
    throw connectionError(e, config) ?? e;
  }

  const store = createFileStore(config.storage);
  const publicStore = createPublicFileStore(config.storage);
  log(`storage = ${store.description}, public files: ${publicStore.description}`);
  const { app, realtime, live, external, auth } = createApp({ config, db, store, publicStore });
  for (const warning of config.warnings) {
    log(`warning: ${warning}`);
  }
  if (external) {
    // External mode (docs/external-auth.md): no start without the login server's keys.
    try {
      await external.start();
    } catch (e) {
      await db.close();
      throw e;
    }
    log(`auth = external, issuer ${external.issuer}`);
  }
  if (auth && config.auth.loginServer) {
    // The login server (docs/login-server.md): its signing key before the first token.
    try {
      await auth.startLoginServer();
    } catch (e) {
      await db.close();
      throw e;
    }
    log(`login server = on, issuer ${config.backendUrl}/auth`);
  }
  const mailer = createMailer(config.email);
  log(`email = ${mailer.description}`);
  if (!config.email.smtp.host && config.environment !== 'local') {
    log(`warning: no UB_SMTP_HOST in ${config.environment}: emails are only written to the log`);
  }
  const jobs = new JobWorker(db, config.jobs);
  // Emails enqueued by ub_email.send() in SQL (docs/email.md).
  jobs.handle(SEND_EMAIL, sendEmailHandler(mailer));
  options.configure?.(app, { config, db, store, jobs, mailer });
  if (config.devMode) {
    // The project's routes and its spec in step (docs/openapi.md): only warnings.
    for (const warning of compareRoutes(loadProjectSpec(config.api.location, fixedSpec()), app.routes)) {
      log(`warning: ${warning}`);
    }
  }
  await realtime.start();

  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port: config.port }, () => resolve(s));
    s.once('error', reject);
  });
  live.attach(server as unknown as HttpServer);
  await live.start();
  await jobs.start();
  const port = (server.address() as AddressInfo).port;
  log(`listening on port ${port}`);

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      // Running jobs finish first (or are left to their lease); open streams would keep the server from closing.
      await jobs.stop();
      await realtime.stop();
      await live.stop();
      await external?.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    })());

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

  return { config, db, app, store, realtime, live, jobs, mailer, port, close };
}

/** A readable error when PostgreSQL can't be reached or refuses the login, or null for any other error. */
function connectionError(e: unknown, config: UnobaseConfig): Error | null {
  const code = (e as { code?: unknown }).code;
  const where = `PostgreSQL at ${config.db.host}:${config.db.port} (database '${config.db.name}', user '${config.db.user}')`;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN') {
    return new Error(`Unobase: cannot reach ${where}. Is it running? Locally: unobase up`, { cause: e });
  }
  if (code === '28P01' || code === '28000' || code === '3D000') {
    return new Error(`Unobase: ${where} refused the connection: ${(e as Error).message}`, { cause: e });
  }
  return null;
}

function log(message: string): void {
  console.log(`Unobase: ${message}`);
}
