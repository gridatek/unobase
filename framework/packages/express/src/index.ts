/**
 * @unobase/express: a Unobase backend in an Express app (docs/get-started/backend.md, "Frameworks").
 *
 *   const backend = await createBackend({ defaults, features: [auth(), rpc()] });
 *   const app = express();
 *   app.use(unobase(backend));
 *   app.get('/custom/hello', (req, res) => { res.json({ hello: requireUser(req).email }); });
 *   await serve(app, backend);
 *
 * A NestJS app on Express works the same way (docs/get-started/backend.md, "NestJS"): `app.use(unobase(backend))` after
 * `NestFactory.create`, `requireUser(req)` with `@Req() req`, and `serve(app, backend)`.
 */
import type { Server as HttpServer } from 'node:http';

import * as core from '@unobase/core/internal';
import type { BackendOptions, UnobaseRequest, AsUserOptions, CurrentUser, RunningBackend, Unobase } from '@unobase/core';
import type { RequestState, RouteInfo } from '@unobase/core/internal';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';

declare global {
  namespace Express {
    interface Request {
      unobase: UnobaseRequest;
    }
  }
}

/** Install before body parsers and routers. The application owns its HTTP server. */
export function install(app: Express, options: BackendOptions | Unobase = {}) {
  return core.installRuntime(options, (backend) => app.use(unobase(backend)), () => routesOf(app));
}

export function roleMiddleware(role: string): RequestHandler {
  return (req, _res, next) => {
    requireRole(req, role);
    next();
  };
}

/**
 * The middleware, first in the app (before body parsers such as `express.json()`: the framework's routes read their
 * own bodies). The framework's routes (`/auth`, `/rpc`, `/storage`…) answer here; for the project's routes it puts who
 * is calling on the request (`requireUser(req)`) and the CORS headers on the response.
 */
export function unobase(backend: Unobase): RequestHandler {
  return (req, res, next) => {
    backend
      .handle(core.toRequest(req, res), { remoteAddress: req.socket.remoteAddress, sent: req.originalUrl })
      .then(async (handled) => {
        if (handled.response) {
          await core.sendResponse(res, handled.response, req.method);
          return;
        }
        req.unobase = core.requestContext(backend.db, handled.state);
        for (const [name, value] of handled.headers) res.append(name, value);
        next();
      })
      .catch(next);
  };
}

/**
 * A NestJS app on Express (`NestFactory.create(AppModule)`): what {@link serve} uses of it. Nest's own types aren't
 * needed: this package doesn't depend on Nest.
 */
export interface NestExpressApp {
  getHttpAdapter(): { getInstance(): unknown };
  useGlobalFilters(...filters: never[]): unknown;
  init(): Promise<unknown>;
  listen(port: number): Promise<unknown>;
  getHttpServer(): unknown;
}

/**
 * Serves the app on `backend.port`, after the project's routes: unknown paths and errors answer the framework's JSON
 * (`{error, message}`), then the features start (WebSockets on the server, workers). An Express app, or a NestJS app on
 * Express: its errors go through {@link errorFilter}.
 */
export async function serve(app: Express | NestExpressApp, backend: Unobase): Promise<RunningBackend> {
  if (isNest(app)) return serveNest(app, backend);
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

function isNest(app: Express | NestExpressApp): app is NestExpressApp {
  return typeof (app as Partial<NestExpressApp>).getHttpAdapter === 'function';
}

/** A NestJS app: its routes are registered (`init`) before the features start, so the backend knows them. */
async function serveNest(app: NestExpressApp, backend: Unobase): Promise<RunningBackend> {
  app.useGlobalFilters(errorFilter(backend) as never);
  await app.init();
  const instance = app.getHttpAdapter().getInstance() as Express;
  return backend.serve({
    routes: () => routesOf(instance),
    listen: async (port) => {
      await app.listen(port);
      return app.getHttpServer() as HttpServer;
    },
  });
}

/** What a NestJS exception filter gets: the response of the request that failed. */
interface ArgumentsHost {
  switchToHttp(): { getResponse<T>(): T };
}

/**
 * A NestJS exception filter for every error (`app.useGlobalFilters(errorFilter(backend))`, which {@link serve} does): the
 * framework's JSON, `{error, message}`. An `ApiError` keeps its status, Nest's own (`NotFoundException`…) theirs.
 */
export function errorFilter(backend: Unobase): { catch(exception: unknown, host: ArgumentsHost): void } {
  return {
    catch(exception, host) {
      const res = host.switchToHttp().getResponse<Response>();
      if (res.headersSent) return;
      const { status, body } = core.errorJson(exception, backend.config.devMode);
      res.status(status).json(body);
    },
  };
}

/**
 * The app's routes, from its router: one for each path of a list. Express doesn't say where an `express.Router` is
 * mounted: its routes are said to be unlisted.
 */
function routesOf(app: Express): RouteInfo[] {
  const stack = (app as unknown as { router?: { stack?: Layer[] } }).router?.stack ?? [];
  const routes: RouteInfo[] = [];
  for (const layer of stack) {
    const route = layer.route;
    if (!route) {
      if (Array.isArray(layer.handle?.stack)) routes.push({ method: 'ALL', path: '*', unlisted: true });
      continue;
    }
    const paths = [route.path].flat(Infinity) as (string | RegExp)[];
    for (const [name, on] of Object.entries(route.methods ?? {})) {
      if (!on) continue;
      const method = name === '_all' ? 'ALL' : name.toUpperCase();
      for (const path of paths) {
        routes.push(path instanceof RegExp ? { method, path: String(path), pattern: path } : { method, path });
      }
    }
  }
  return routes;
}

interface Layer {
  route?: { path?: unknown; methods?: Record<string, boolean> };
  handle?: { stack?: unknown };
}

/** Who is calling (set by {@link unobase}). */
export function stateOf(req: Request): RequestState {
  const state = req.unobase;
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
