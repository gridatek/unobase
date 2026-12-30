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
import { push } from '@unobase/push';
import { realtime, type Connections, type RealtimeChannel } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { type FileStore, storage } from '@unobase/storage';
import type { Feature, FeatureContext, Unobase, UnobaseOptions } from '@unobase/core';

import { assertDocumented } from './contract.ts';

/** Every feature, in their order, with these channels. */
export function allFeatures(channels: RealtimeChannel[] = []): Feature[] {
  return [auth(), rpc(), storage(), realtime(channels), jobs(), email(), push(), openapi(), admin()];
}

export interface TestServer {
  port: number;
  close(): Promise<void>;
}

/** Listen on the configured port (zero selects a free port) and stop the sockets before waiting for the HTTP connections. */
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
      try {
        await runtime.stop();
      } finally {
        await closed;
        await runtime.close();
      }
    },
  };
}

export interface RunningServer extends FeatureContext, TestServer {
  storage: FileStore;
  realtime: Connections;
  jobs: JobWorker;
  email: Mailer;
}

export interface StartOptions extends UnobaseOptions {
  /** The project's routes and job handlers, in its Hono app. */
  configure?: (app: Hono, ub: Unobase) => void | Promise<void>;
  /** The error codes of the test's own plugins: the framework's are in the API's document. */
  ownCodes?: readonly string[];
}

/**
 * An error of the framework's own routes is as the API's document says, its code too; else the test fails. Better Auth's
 * and the health check's have their own shape.
 */
async function checkError(
  { app }: FeatureContext,
  { method, url }: Request,
  response: Response,
  ownCodes: readonly string[],
): Promise<void> {
  const { pathname } = new URL(url);
  const ownShape = pathname.startsWith('/api/auth/') || pathname === '/api/health';
  if (response.status < 400 || method === 'HEAD' || ownShape || !app.answers(method, pathname)) return;
  const body = (await response.clone().json()) as { error?: string };
  if (ownCodes.includes(body.error ?? '')) return;
  // Out of the request, which would answer it as another error.
  setImmediate(() => assertDocumented('Error', body));
}

/** Starts the backend with every feature (or `features`), in a Hono app. */
export async function start(options: StartOptions = {}): Promise<RunningServer> {
  const { configure, ownCodes = [], ...rest } = options;
  // No file: the settings in code, `env` (the test database's, with each test's).
  const app = new Hono();
  const runtime = await mountUnobase(app, { features: allFeatures(), ...rest, settings: rest.settings ?? rest.env ?? {} });
  try {
    app.onError(unobaseErrorHandler(runtime));
    app.notFound(c => c.json({ error: 'not_found', message: 'Not found' }, 404));
    await configure?.(app, runtime);
    const answer = async (request: Request, env: object) => {
      const response = await app.fetch(request, env);
      await checkError(runtime as unknown as FeatureContext, request, response, ownCodes);
      return response;
    };
    const http = await listenHttp(createServer(getRequestListener(answer)), runtime);
    return { ...runtime, ...http } as RunningServer;
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
