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
  refuseBefore(app);
  return core.mountRuntime(
    options,
    (backend) => {
      // Again once the backend exists: routes added meanwhile, without the await.
      refuseBefore(app);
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
  return (error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const { status, body } = core.errorJson(error, unobase.config.devMode, req);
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
 * What is added first runs first: a route before Unobase's middleware would run without the access rule, and a body
 * parser would leave Unobase's routes an empty body. Other middleware may come first.
 */
function refuseBefore(app: Express): void {
  const layers = layersOf(app);
  const found = [
    ...routesOf(app).filter((route) => !route.unlisted).map(({ method, path }) => `  ${method} ${path}`),
    ...(layers.some(({ handle }) => isRouter(handle)) ? ['  a router (app.use(path, router))'] : []),
    ...(layers.some(isMountedApp) ? ['  another app (app.use(path, app))'] : []),
  ];
  if (found.length > 0) {
    throw new Error(
      'Unobase: `await mountUnobase(app, options)` must come before the routes, with its `await`. Added before it:\n' + found.join('\n'),
    );
  }
  const parser = layers.find((layer) => BODY_PARSERS[layer.name] && takesBodies(layer));
  if (parser) {
    throw new Error(
      `Unobase: \`await mountUnobase(app, options)\` must come before the body parsers: ${BODY_PARSERS[parser.name]} would take the bodies ` +
        "of Unobase's own routes (the logins, the SQL functions)",
    );
  }
}

/** Express's own parsers, by the names of their functions. */
const BODY_PARSERS: Record<string, string> = {
  jsonParser: 'express.json()',
  urlencodedParser: 'express.urlencoded()',
  textParser: 'express.text()',
  rawParser: 'express.raw()',
};

/** Whether a middleware runs on some of the framework's paths. */
function takesBodies(layer: Layer): boolean {
  const under = [layer.rawPath].flat().some((path) => typeof path === 'string' && core.FRAMEWORK_PATHS.some((prefix) => path.startsWith(`${prefix}/`)));
  return under || core.FRAMEWORK_PATHS.some((path) => layer.match(path));
}

/** The app's routes, those of its Routers too: one for each path of a list. Those of another app are unlisted. */
function routesOf(app: Express): core.RouteInfo[] {
  return routesIn(layersOf(app), ['']);
}

/** `mounts`: where the layers' router is, `/orders` for `app.use('/orders', router)`. */
function routesIn(layers: Layer[], mounts: string[]): core.RouteInfo[] {
  const onApp = mounts.length === 1 && mounts[0] === '';
  /** Full paths. `null`: no one can tell, an expression says nothing of the paths it matches, and inside a Router even less. */
  const under = (paths: unknown) =>
    [paths].flat(Infinity).flatMap((path): (string | RegExp | null)[] => {
      if (path instanceof RegExp) return [onApp ? path : null];
      return mounts.map((mount) => (path === '/' && mount !== '' ? mount : `${mount}${String(path)}`));
    });
  return layers.flatMap((layer): core.RouteInfo[] => {
    if (layer.route) {
      const paths = under(layer.route.path);
      const methods = Object.entries(layer.route.methods ?? {}).filter(([, on]) => on).map(([name]) => (name === '_all' ? 'ALL' : name.toUpperCase()));
      return methods.flatMap((method) =>
        paths.map((path) => {
          if (path === null) return { method, path: '*', unlisted: true };
          return typeof path === 'string' ? { method, path } : { method, path: String(path), pattern: path };
        }),
      );
    }
    if (isMountedApp(layer)) return [UNLISTED];
    if (!isRouter(layer.handle)) return [];
    const inside = under(layer.rawPath);
    const known = inside.filter((path) => typeof path === 'string').map((path) => path.replace(/\/$/, ''));
    return [...routesIn(layer.handle.stack, known), ...(known.length < inside.length ? [UNLISTED] : [])];
  });
}

const UNLISTED: core.RouteInfo = { method: 'ALL', path: '*', unlisted: true };

const layersOf = (app: Express): Layer[] => (app as unknown as { router?: { stack?: Layer[] } }).router?.stack ?? [];
const isRouter = (handle: Layer['handle']): handle is { stack: Layer[] } => Array.isArray((handle as { stack?: unknown } | undefined)?.stack);
/** `app.use(path, otherApp)`: Express wraps it in a function of this name. */
const isMountedApp = (layer: Layer): boolean => layer.name === 'mounted_app';

/** A route or a middleware of a router, as Express keeps it (the `router` package). */
interface Layer {
  name: string;
  /** Where `use()` put it: a path or a list. */
  rawPath?: unknown;
  route?: { path?: unknown; methods?: Record<string, boolean> };
  handle?: unknown;
  match(path: string): unknown;
}
