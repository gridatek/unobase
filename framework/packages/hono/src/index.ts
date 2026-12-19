/**
 * @unobase/hono: a Unobase backend in a Hono app (docs/get-started/backend.md, "Frameworks"), served on Node.
 *
 *   const backend = await createBackend({ defaults, features: [auth(), rpc()] });
 *   const app = new Hono();
 *   app.use(unobase(backend));
 *   app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
 *   await serve(app, backend);
 */
import type { Server as HttpServer } from 'node:http';

import { serve as serveNode } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import * as core from '@unobase/core/internal';
import type { AsUserOptions, CurrentUser, RunningBackend, Unobase } from '@unobase/core';
import type { RequestState } from '@unobase/core/internal';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

declare module 'hono' {
  interface ContextVariableMap {
    /** Who is calling, set by {@link unobase}. */
    unobase: RequestState;
  }
}

/**
 * The middleware, first in the app: the framework's routes (`/auth`, `/rpc`, `/storage`…) answer here; for the
 * project's routes it puts who is calling on the context (`requireUser(c)`) and the CORS headers on the response.
 */
export function unobase(backend: Unobase): MiddlewareHandler {
  return async (c, next) => {
    const handled = await backend.handle(c.req.raw, { remoteAddress: remoteAddress(c) });
    if (handled.response) return handled.response;
    c.set('unobase', handled.state);
    for (const [name, value] of handled.headers) c.header(name, value, { append: true });
    await next();
    return undefined;
  };
}

/**
 * Serves the app on `backend.port`: errors and unknown paths answer the framework's JSON (`{error, message}`), then
 * the features start (WebSockets on the server, workers). After the project's routes.
 */
export async function serve(app: Hono, backend: Unobase): Promise<RunningBackend> {
  app.onError((e, c) => {
    const { status, body } = core.errorJson(e, backend.config.devMode);
    return c.json(body, status as ContentfulStatusCode);
  });
  app.notFound((c) => c.json({ error: 'not_found', message: 'Not found' } satisfies core.ErrorBody, 404));
  return backend.serve({
    // Hono doesn't tell `app.use` from `app.all`: one for many addresses is taken for a middleware.
    routes: () =>
      app.routes.map(({ method, path }) =>
        method === 'ALL' && path.includes('*') ? { method, path, middleware: true } : { method, path },
      ),
    listen: (port) =>
      new Promise<HttpServer>((resolve, reject) => {
        const server = serveNode({ fetch: app.fetch, port }, () => resolve(server as HttpServer));
        server.once('error', reject);
      }),
  });
}

/** Who is calling (set by {@link unobase}). */
export function stateOf(c: Context): RequestState {
  const state = c.get('unobase');
  if (!state) throw new Error('Unobase: app.use(unobase(backend)) must come before the routes');
  return state;
}

/** The logged-in user, or null. */
export function userOf(c: Context): CurrentUser | null {
  return stateOf(c).user;
}

/** The logged-in user, or a 401 `unauthorized` error. */
export function requireUser(c: Context): CurrentUser {
  return core.requireUser(stateOf(c));
}

/** The logged-in user if they have this role: else 401 `unauthorized` or 403 `forbidden`. */
export function requireRole(c: Context, role: string): CurrentUser {
  return core.requireRole(stateOf(c), role);
}

/** What SQL knows of the session besides its user, for `db.asUser(user.id, …, sqlOptions(c))`. */
export function sqlOptions(c: Context): AsUserOptions {
  return core.sqlOptions(stateOf(c));
}

function remoteAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}
