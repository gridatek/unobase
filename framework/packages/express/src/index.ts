/** Native Express integration. Install before application routes. */
import type { UnobaseOptions, UnobaseRequestContext, Unobase } from '@unobase/core';
import * as core from '@unobase/core/internal';
import type { Express, RequestHandler } from 'express';

declare global {
  namespace Express {
    interface Request {
      unobase: UnobaseRequestContext;
    }
  }
}

/** Install before body parsers and routers. The application owns its HTTP server. */
export function mountUnobase(app: Express, options: UnobaseOptions = {}) {
  return core.mountRuntime(options, (backend) => app.use(middleware(backend)), () => routesOf(app));
}

export function roleGuard(role: string): RequestHandler {
  return (req, _res, next) => {
    req.unobase.requireRole(role);
    next();
  };
}

/**
 * The middleware, first in the app (before body parsers such as `express.json()`: the framework's routes read their
 * own bodies). The framework's routes (`/auth`, `/rpc`, `/storage`…) answer here; for the project's routes it puts who
 * is calling on the request (`req.unobase.requireUser()`) and the CORS headers on the response.
 */
function middleware(backend: Unobase): RequestHandler {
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
