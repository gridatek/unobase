/** Native Express integration. Install before application routes. */
import type { Unobase, UnobaseOptions, UnobaseRequestContext } from '@unobase/core';
import * as core from '@unobase/core/internal';
import type { ErrorRequestHandler, Express, RequestHandler } from 'express';

declare global {
  namespace Express {
    interface Request {
      unobase: UnobaseRequestContext;
    }
  }
}

/** Install before body parsers and routers. The application owns its HTTP server. */
export async function mountUnobase(app: Express, options: UnobaseOptions = {}): Promise<Unobase> {
  refuseRoutesBefore(app);
  return core.mountRuntime(
    options,
    (backend) => {
      // Again once the backend exists: routes added meanwhile, without the await.
      refuseRoutesBefore(app);
      app.use(core.nodeMiddleware(backend));
    },
    () => routesOf(app),
  );
}

export function roleGuard(role: string): RequestHandler {
  return (req, _res, next) => {
    req.unobase.requireRole(role);
    next();
  };
}

/**
 * Last in the app, `app.use(unobaseErrorHandler(unobase))`: the project's errors as the framework's JSON,
 * `{error, message}`. An `ApiError` keeps its status, a PostgreSQL error is mapped as in `/api/rpc` (a constraint: 409
 * `conflict`), Express's own client errors (a body it can't parse, too large) theirs, a bug is a 500 `internal_error`,
 * logged, its message only in dev mode.
 */
export function unobaseErrorHandler(unobase: Unobase): ErrorRequestHandler {
  return (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const { status, body } = core.errorJson(error, unobase.config.devMode);
    res.status(status).json(body);
  };
}

/** After the routes, `app.use(unobaseNotFoundHandler())`: an unknown path answers 404 `{"error": "not_found"}`. */
export function unobaseNotFoundHandler(): RequestHandler {
  return (_req, res) => {
    res.status(404).json(core.NOT_FOUND_BODY);
  };
}

/**
 * Routes run in the order they are added: one added before Unobase's middleware would run without it, without the
 * access rule. Middleware may come first.
 */
function refuseRoutesBefore(app: Express): void {
  const before = routesOf(app);
  if (before.length === 0) return;
  throw new Error(
    'Unobase: `await mountUnobase(app, options)` must come before the routes, with its `await`. Added before it:\n' +
      before.map((route) => (route.unlisted ? '  a router (app.use(path, router))' : `  ${route.method} ${route.path}`)).join('\n'),
  );
}

/**
 * The app's routes, from its router: one for each path of a list. Express doesn't say where an `express.Router` is
 * mounted: its routes are said to be unlisted.
 */
function routesOf(app: Express): core.RouteInfo[] {
  const stack = (app as unknown as { router?: { stack?: Layer[] } }).router?.stack ?? [];
  const routes: core.RouteInfo[] = [];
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
