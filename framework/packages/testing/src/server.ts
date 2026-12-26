/**
 * The backend for the integration tests: every feature (or the ones given), served in a Hono app by `@unobase/hono`, as
 * a project's backend is (docs/get-started/backend.md); its parts typed as present (each feature adds them to `FeatureContext`, optional).
 */
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';

import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { email, type Mailer } from '@unobase/email';
import { unobaseErrorHandler, mountUnobase } from '@unobase/hono';
import { type JobWorker, jobs } from '@unobase/jobs';
import { openapi } from '@unobase/openapi';
import { type LiveHub, realtime, type RealtimeHub } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { type FileStore, storage } from '@unobase/storage';
import type { Feature, FeatureContext, Unobase, UnobaseOptions } from '@unobase/core';

/** Every feature, in their order. */
export function allFeatures(): Feature[] {
  return [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()];
}

export interface TestServer {
  port: number;
  close(): Promise<void>;
}

/** Listen on the configured port (zero selects a free port) and stop streams before waiting for the HTTP connections. */
export async function listenHttp(
  server: Server,
  runtime: Unobase,
): Promise<TestServer> {
  try {
    await runtime.start(server);
    server.listen(runtime.config.port);
    await once(server, 'listening');
  } catch (error) {
    await runtime.close();
    throw error;
  }
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      await runtime.stop();
      await closed;
      await runtime.close();
    },
  };
}

export interface RunningServer extends FeatureContext, TestServer {
  storage: FileStore;
  realtime: RealtimeHub;
  live: LiveHub;
  jobs: JobWorker;
  email: Mailer;
}

export interface StartOptions extends UnobaseOptions {
  /** The project's routes and job handlers, in its Hono app. */
  configure?: (app: Hono, ub: Unobase) => void | Promise<void>;
}

/** Starts the backend with every feature (or `features`), in a Hono app. */
export async function start(options: StartOptions = {}): Promise<RunningServer> {
  const { configure, ...rest } = options;
  // No file: the settings in code, `env` (the test database's, with each test's).
  const app = new Hono();
  const runtime = await mountUnobase(app, { features: allFeatures(), ...rest, settings: rest.settings ?? rest.env ?? {} });
  try {
    app.onError(unobaseErrorHandler(runtime));
    app.notFound(c => c.json({ error: 'not_found', message: 'Not found' }, 404));
    await configure?.(app, runtime);
    const http = await listenHttp(createServer(getRequestListener(app.fetch)), runtime);
    // Over the runtime, not a copy: `user` is read when asked.
    return Object.assign(Object.create(runtime), http) as RunningServer;
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
