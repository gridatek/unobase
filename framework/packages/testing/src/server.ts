/**
 * The backend for the integration tests: every feature (or the ones given), served in a Hono app by `@unobase/hono`, as
 * a project's backend is (docs/get-started/backend.md); its parts typed as present (each feature adds them to `Backend`, optional).
 */
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';

import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { email, type Mailer } from '@unobase/email';
import { errorHandler, install } from '@unobase/hono';
import { type JobWorker, jobs } from '@unobase/jobs';
import { openapi } from '@unobase/openapi';
import { type LiveHub, realtime, type RealtimeHub } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { type FileStore, storage } from '@unobase/storage';
import type { Backend, BackendOptions, Feature } from '@unobase/core';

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
  runtime: { backend: Backend; start(server: Server): Promise<void>; close(): Promise<void> },
): Promise<TestServer> {
  try {
    await runtime.start(server);
    server.listen(runtime.backend.config.port);
    await once(server, 'listening');
  } catch (error) {
    await runtime.close();
    throw error;
  }
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      await runtime.close();
      await closed;
    },
  };
}

export interface RunningServer extends Backend, TestServer {
  storage: FileStore;
  realtime: RealtimeHub;
  live: LiveHub;
  jobs: JobWorker;
  email: Mailer;
}

export interface StartOptions extends BackendOptions {
  /** The project's routes and job handlers, in its Hono app. */
  configure?: (app: Hono, backend: Backend) => void | Promise<void>;
}

/** Starts the backend with every feature (or `features`), in a Hono app. */
export async function start(options: StartOptions = {}): Promise<RunningServer> {
  const { configure, ...rest } = options;
  // No file: the settings in code, `env` (the test database's, with each test's).
  const app = new Hono();
  const runtime = await install(app, { features: allFeatures(), ...rest, settings: rest.settings ?? rest.env ?? {} });
  try {
    app.onError(errorHandler(runtime.backend));
    app.notFound(c => c.json({ error: 'not_found', message: 'Not found' }, 404));
    await configure?.(app, runtime.backend);
    const http = await listenHttp(createServer(getRequestListener(app.fetch)), runtime);
    return { ...runtime.backend, ...http } as RunningServer;
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
