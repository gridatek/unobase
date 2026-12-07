import {
  type Backend,
  type Db,
  type Env,
  type RunningBackend,
  start as startBackend,
  type UnobaseConfig,
  type UnobaseEnv,
} from '@unobase/core';
import type { Mailer } from '@unobase/email';
import type { JobWorker } from '@unobase/jobs';
import type { LiveHub, RealtimeHub } from '@unobase/realtime';
import type { FileStore } from '@unobase/storage';
import type { Hono } from 'hono';

import { allPieces } from './pieces.ts';

/** What `configure` gets: the backend with every piece's parts. */
export interface ServerContext extends Backend {
  config: UnobaseConfig;
  db: Db;
  store: FileStore;
  jobs: JobWorker;
  mailer: Mailer;
}

export interface StartOptions {
  /** Defaults to `process.env`. */
  env?: Env;
  /** The project's local defaults, used when a variable is unset (see `loadConfig`). */
  defaults?: Env;
  /** Adds the project's own routes, and its job handlers (`jobs.handle`, docs/jobs.md). */
  configure?: (app: Hono<UnobaseEnv>, context: ServerContext) => void | Promise<void>;
  /** Stop cleanly on SIGINT and SIGTERM. Default true. */
  handleSignals?: boolean;
}

export interface RunningServer extends RunningBackend {
  store: FileStore;
  /** Realtime events of this instance (docs/realtime.md). */
  realtime: RealtimeHub;
  /** Live channels of this instance (docs/realtime.md). */
  live: LiveHub;
  /** Background jobs run by this instance (docs/jobs.md). */
  jobs: JobWorker;
  /** Sends the `send_email` jobs (docs/email.md). */
  mailer: Mailer;
}

/**
 * Starts a Unobase backend with every piece (auth, rpc, storage, realtime, jobs, email, openapi, admin): reads the
 * configuration, checks the database is up to date (it never migrates, see docs/migrations.md), then listens. Rejects
 * without listening if the check fails. To choose the pieces, use `start()` of @unobase/core.
 */
export async function start(options: StartOptions = {}): Promise<RunningServer> {
  const { configure, ...rest } = options;
  const running = await startBackend({
    ...rest,
    pieces: allPieces(),
    configure: configure && ((app, backend) => configure(app, backend as ServerContext)),
  });
  return running as RunningServer;
}
