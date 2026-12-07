/**
 * @unobase/express: a Unobase backend in an Express app (docs/backend.md, "Frameworks").
 *
 *   const backend = await createBackend({ defaults, pieces: [auth(), rpc()] });
 *   const app = express();
 *   app.use(unobase(backend));
 *   app.get('/custom/hello', (req, res) => { res.json({ hello: requireUser(req).email }); });
 *   await serve(app, backend);
 */
import type { Server as HttpServer } from 'node:http';

import * as core from '@unobase/core';
import type { AsUserOptions, CurrentUser, RequestState, RouteInfo, RunningBackend, Unobase } from '@unobase/core';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';

const states = new WeakMap<Request, RequestState>();

/**
 * The middleware, first in the app (before body parsers such as `express.json()`: the framework's routes read their
 * own bodies). The framework's routes (`/auth`, `/rpc`, `/storage`…) answer here; for the project's routes it puts who
 * is calling on the request (`requireUser(req)`) and the CORS headers on the response.
 */
export function unobase(backend: Unobase): RequestHandler {
  return (req, res, next) => {
    backend
      .handle(core.toRequest(req, res), { remoteAddress: req.socket.remoteAddress })
      .then(async (handled) => {
        if (handled.response) {
          await core.sendResponse(res, handled.response, req.method);
          return;
        }
        states.set(req, handled.state);
        for (const [name, value] of handled.headers) res.append(name, value);
        next();
      })
      .catch(next);
  };
}

/**
 * Serves the app on `UB_BACKEND_PORT`, after the project's routes: unknown paths and errors answer the framework's JSON
 * (`{error, message}`), then the pieces start (WebSockets on the server, workers).
 */
export async function serve(app: Express, backend: Unobase): Promise<RunningBackend> {
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'not_found', message: 'Not found' } satisfies core.ErrorBody);
  });
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const { status, body } = core.errorJson(error, backend.config.devMode);
    res.status(status).json(body);
  });
  return backend.serve({
    routes: () => routesOf(app),
    listen: (port) =>
      new Promise<HttpServer>((resolve, reject) => {
        const server = app.listen(port);
        server.once('listening', () => resolve(server));
        server.once('error', reject);
      }),
  });
}

/** The app's routes, from its router. */
function routesOf(app: Express): RouteInfo[] {
  const stack = (app as unknown as { router?: { stack?: Layer[] } }).router?.stack ?? [];
  const routes: RouteInfo[] = [];
  for (const layer of stack) {
    const route = layer.route;
    if (!route || typeof route.path !== 'string') continue;
    for (const [method, on] of Object.entries(route.methods ?? {})) {
      if (on && method !== '_all') routes.push({ method: method.toUpperCase(), path: route.path });
    }
  }
  return routes;
}

interface Layer {
  route?: { path?: unknown; methods?: Record<string, boolean> };
}

/** Who is calling (set by {@link unobase}). */
export function stateOf(req: Request): RequestState {
  const state = states.get(req);
  if (!state) throw new Error('Unobase: app.use(unobase(backend)) must come before the routes');
  return state;
}

/** The logged-in user, or null. */
export function userOf(req: Request): CurrentUser | null {
  return stateOf(req).user;
}

/** The logged-in user, or a 401 `unauthorized` error. */
export function requireUser(req: Request): CurrentUser {
  return core.requireUser(stateOf(req));
}

/** The logged-in user if they have this role: else 401 `unauthorized` or 403 `forbidden`. */
export function requireRole(req: Request, role: string): CurrentUser {
  return core.requireRole(stateOf(req), role);
}

/** What SQL knows of the session besides its user, for `db.asUser(user.id, …, sqlOptions(req))`. */
export function sqlOptions(req: Request): AsUserOptions {
  return core.sqlOptions(stateOf(req));
}
