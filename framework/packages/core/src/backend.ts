import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { ConfigError, devModeWarning, type Env, loadConfig, type UnobaseConfig } from './config.ts';
import { cors } from './cors.ts';
import { createDb, type Db } from './db.ts';
import { ApiError, createErrorHandler } from './errors.ts';
import { Context, type RequestState } from './http/context.ts';
import { type RouteInfo, Router } from './http/router.ts';
import { checkPublicRoutes, checkPublicRoutesExist, checkPublicRoutesOpen, isFrameworks, isPublicRoute } from './public-routes.ts';
import { verifyDatabase } from './migrations/check.ts';
import { checkOptions } from './options.ts';
import { codeSettingsProblems, fileSettings, runtimeVariables } from './settings.ts';
import type { Sessions } from './sessions.ts';
import { hasBearer, readToken } from './tokens.ts';

/**
 * A running backend's shared parts, given to every feature and to the project's `configure`. Each feature's package adds
 * what it creates (`jobs`, `store`, `functions`…) to this interface, optional: present when the feature is used.
 */
export interface Backend {
  config: UnobaseConfig;
  db: Db;
  /**
   * The framework's routes and middleware: the features add theirs. On standard requests, so that any framework runs them
   * (the adapters: `@unobase/hono`, `@unobase/express`, `@unobase/fastify`); the project's routes are in its app.
   */
  app: Router;
  /** The routes of the project's app (its framework's), known once it is served: e.g. one replacing an SQL function. */
  projectRoutes(): RouteInfo[];
  /**
   * Finds a token's session: the auth feature's. Without it there is none: every request is anonymous, and the access
   * rule (login required except on open paths) is off.
   */
  sessions: Sessions;
  /** Sessions that end: the auth feature reports them; features that keep connections open (realtime) close theirs. */
  sessionEvents: SessionEvents;
  /** Writes a line to the log, after `Unobase: `. */
  log(message: string): void;
}

/**
 * A part of the backend in its own package (docs/contributing/architecture.md, "The backend"): `auth()`, `rpc()`, `storage()`…
 * Every hook is optional; they run in the list's order (`stop` in reverse), each phase for every feature before the next.
 */
export interface Feature {
  /** Its name, e.g. `auth`: in logs and errors. */
  readonly name: string;
  /** The features it needs, earlier in the list (e.g. email needs jobs). */
  readonly needs?: readonly string[];
  /** Paths open without a session. The access rule: every other path requires a logged-in user (401). */
  isOpen?(path: string): boolean;
  /** Paths where a refused Bearer token makes the request anonymous instead of a 401 (e.g. logging in again). */
  allowsRefusedToken?(path: string): boolean;
  /** Creates the feature's parts and puts them on `backend`, before any route. May refuse to start (throw). */
  setup?(backend: Backend): void | Promise<void>;
  /** Middleware before CORS. */
  first?(backend: Backend): void;
  /** Middleware after CORS, before the session is read. */
  before?(backend: Backend): void;
  /** Middleware after the session and the access rule: `c.user` is known. */
  guard?(backend: Backend): void;
  /** The feature's routes. */
  routes?(backend: Backend): void;
  /** Middleware after every route of the framework and the access rule: what is left is for the project's routes. */
  last?(backend: Backend): void;
  /**
   * Once the project's routes are known, before listening: starting listeners, reading keys. May refuse to start
   * (throw).
   */
  start?(backend: Backend): void | Promise<void>;
  /** Background work that also runs without an HTTP server. */
  ready?(backend: Backend): void | Promise<void>;
  /** Attach to the HTTP server. With native startup it may not yet be listening. */
  listening?(backend: Backend, server: HttpServer): void | Promise<void>;
  /** Stops what the feature started. */
  stop?(backend: Backend): void | Promise<void>;
}

/** Sessions that end (logout, or the login server's notice), for whoever keeps connections open for them. */
export class SessionEvents {
  readonly #logout = new Set<(sessionKey: string) => void>();
  readonly #ended = new Set<() => void>();

  /** Calls `listener` with the session key of every logout. */
  onLogout(listener: (sessionKey: string) => void): void {
    this.#logout.add(listener);
  }

  /** Calls `listener` when some sessions ended and the open connections must be checked again. */
  onEnded(listener: () => void): void {
    this.#ended.add(listener);
  }

  logout(sessionKey: string): void {
    for (const listener of this.#logout) listener(sessionKey);
  }

  ended(): void {
    for (const listener of this.#ended) listener();
  }
}

/** No auth feature: no session for any token. */
export const NO_SESSIONS: Sessions = { session: async () => null };

export interface BackendOptions {
  /**
   * The backend's config.yaml (docs/get-started/backend.md), which `unobase backend-config` writes from the project's
   * unobase.yaml: one environment's settings, `${…}` taken from the environment variables. Never unobase.yaml itself.
   * Not given (nor `settings`): the config.yaml one folder above the script that started the process, where
   * `unobase backend-config` writes it: `backend/config.yaml` for `backend/src/main.ts` (or a build's
   * `backend/dist/main.js`), wherever it runs from.
   */
  config?: string;
  /**
   * Settings given in code, by key as unobase.yaml writes them (`{ 'backend.port': '0' }`), over the file's; without a
   * file, all of them (tests). A key that isn't a setting is refused.
   */
  settings?: Env;
  /** Where `${…}`, `UB_ENV` and `UB_DEV_MODE` are read: `process.env` by default. No other variable is read. */
  env?: Env;
  /** Used when the file doesn't set it: the backend's own files (`openapi.file`). */
  defaults?: Env;
  /** The backend's features, e.g. `[auth(), rpc(), storage()]`. None: health and the project's routes only. */
  features?: readonly Feature[];
  /**
   * The project's own routes visitors may call without a login, as their routes write them: `['/custom/webhook',
   * '/custom/products/:id']`, every method of each. Any other route of the project answers them 401.
   */
  publicRoutes?: readonly string[];
  /** With serve(), stop cleanly on SIGINT and SIGTERM. Native frameworks manage their own signals. */
  handleSignals?: boolean;
}

const OPTIONS: Record<keyof BackendOptions, true> = {
  config: true,
  settings: true,
  env: true,
  defaults: true,
  features: true,
  publicRoutes: true,
  handleSignals: true,
};

/** Where a request goes: the framework's response, or the project's app with who is calling. */
export type Handled =
  | { response: Response }
  | {
      response: null;
      /** Who is calling: for the project's routes (`requireUser`…). */
      state: RequestState;
      /** Headers for the project's response (CORS). */
      headers: Headers;
    };

/** What the adapter knows of a request besides the request itself. */
export interface RequestInfo {
  /** The caller's IP address. */
  remoteAddress?: string;
  /** The address as it was sent (`/a/./b?c`), when the framework routes it so; the request's `URL` is cleaned. */
  sent?: string;
}

/** How an adapter serves the backend with its framework's app. */
export interface ServeOptions {
  /** Starts the framework's HTTP server on this port (0: any free one), with the adapter's middleware. */
  listen(port: number): Promise<HttpServer>;
  /** The routes of the project's app. */
  routes(): RouteInfo[];
}

/**
 * A backend not yet served: the features are set up and its routes ready. An adapter answers requests with
 * {@link Unobase.handle} and serves it with {@link Unobase.serve}: `serve(app, backend)` of `@unobase/hono`,
 * `@unobase/express` or `@unobase/fastify` (docs/get-started/backend.md).
 */
export interface Unobase extends Backend {
  /**
   * Runs the framework's middleware and routes: CORS, who is calling, the access rule, the features' routes. Errors are
   * answered here. Null response: the request is the project's.
   */
  handle(request: Request, info?: RequestInfo): Promise<Handled>;
  /** Validate routes and start features without listening or taking ownership of the application's server. */
  start(options?: { server?: HttpServer; routes?: () => RouteInfo[] }): Promise<void>;
  /** Starts the features and the HTTP server, then what runs once it listens (WebSockets, workers). */
  serve(options: ServeOptions): Promise<RunningBackend>;
  /** Stops features and closes the pool once. An application-owned server stays open. */
  close(): Promise<void>;
}

export interface RunningBackend extends Backend {
  /** The port actually listened on (useful with `backend.port=0`). */
  port: number;
  /** Stops accepting requests and the features, then closes the database pool. */
  close(): Promise<void>;
}

/**
 * Creates a Unobase backend with its features: reads the configuration, checks the database is up to date (it never
 * migrates, see docs/database/migrations.md), sets the features up. Rejects if the check or a feature fails. Then an adapter serves
 * it with the project's app.
 */
export async function createBackend(options: BackendOptions = {}): Promise<Unobase> {
  return createRuntime('createBackend', options);
}

/** For native adapters and standalone workers. Call start before handling requests. */
export function createUnobase(options: BackendOptions = {}): Promise<Unobase> {
  return createRuntime('createUnobase', options);
}

async function createRuntime(factory: 'createBackend' | 'createUnobase', options: BackendOptions): Promise<Unobase> {
  checkOptions(factory, options, OPTIONS);
  const features = options.features ?? [];
  checkFeatures(features);
  checkPublicRoutes(options.publicRoutes);
  const publicRoutes = options.publicRoutes ?? [];
  const env = options.env ?? process.env;
  let file = options.config;
  if (file === undefined && options.settings === undefined) {
    file = defaultConfigFile();
    if (!existsSync(file)) {
      throw new ConfigError([
        `${factory}: no config.yaml at ${file}, one folder above the backend's main script: npx unobase backend-config writes it (or config names another)`,
      ]);
    }
  }
  // By key, as unobase.yaml writes them: an old UB_ name or a typo is refused, not ignored.
  const named = [
    ...codeSettingsProblems('settings', options.settings ?? {}),
    ...codeSettingsProblems('defaults', options.defaults ?? {}),
  ];
  if (named.length > 0) throw new ConfigError(named);
  const config = loadConfig(
    runtimeVariables(env),
    {
      ...options.defaults,
      ...(file !== undefined ? fileSettings(resolve(file), env) : {}),
      ...options.settings,
    },
    { auth: features.some((feature) => feature.name === 'auth') },
  );
  const db = createDb(config.db);
  log(`dev mode = ${config.devMode ? 'on' : 'off'}, environment = ${config.environment}`);
  const warning = devModeWarning(config);
  if (warning) console.warn(`Unobase: WARNING: ${warning}`);

  try {
    if (config.db.location === '') {
      // config.yaml: no db/ folder; unobase migrate keeps the database current.
      log('database not checked against the SQL files (unobase migrate keeps it current)');
    } else {
      const applied = await verifyDatabase(db.sql, config.db.location, config.environment);
      log(`database is up to date (${applied} migrations applied)`);
    }
  } catch (e) {
    await db.close();
    throw connectionError(e, config) ?? e;
  }
  for (const warning of config.warnings) {
    log(`warning: ${warning}`);
  }

  let projectRoutes: () => RouteInfo[] = () => [];
  const backend: Backend = {
    config,
    db,
    app: new Router(),
    projectRoutes: () => projectRoutes(),
    sessions: NO_SESSIONS,
    sessionEvents: new SessionEvents(),
    log,
  };
  const started: Feature[] = [];
  let starting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let ownedServer: HttpServer | undefined;
  let removeSignals: (() => void) | undefined;
  const shutdown = async (): Promise<void> => {
    removeSignals?.();
    const errors: unknown[] = [];
    // Stop streams and workers before waiting for connections. One broken hook must not leak the pool.
    for (const feature of [...started].reverse()) {
      try {
        await feature.stop?.(backend);
      } catch (error) {
        errors.push(error);
      }
    }
    const server = ownedServer;
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    if (errors.length) throw new AggregateError(errors, 'Unobase: shutdown failed');
  };
  // A concurrent close waits for the hook in progress before tearing down resources.
  const close = (): Promise<void> => (closing ??= starting ? starting.then(shutdown, shutdown) : shutdown());

  try {
    for (const feature of features) {
      await feature.setup?.(backend);
      started.push(feature);
    }
    buildApp(backend, features, publicRoutes);
  } catch (e) {
    await close().catch(() => {});
    throw e;
  }

  const onError = createErrorHandler(config.devMode);
  // createBackend also supports custom adapters that use handle() directly, before serve().
  let ready = factory === 'createBackend';

  const handle = async (request: Request, info: RequestInfo = {}): Promise<Handled> => {
    if (!ready || closing) {
      return { response: Response.json({ error: 'unavailable', message: 'Backend is not running' }, { status: 503 }) };
    }
    const c = new Context(request, config.maxBodySizeKb * 1024, info.remoteAddress, info.sent);
    const response = await backend.app.dispatch(c, onError);
    return response ? { response } : { response: null, state: c.state, headers: c.headers };
  };

  // Both entry points validate the same final route list. Only serve owns the socket and process signals.
  const startRuntime = async (
    routes: () => RouteInfo[],
    attach: () => Promise<HttpServer | undefined>,
  ): Promise<void> => {
    if (closing) throw new Error('Unobase: the backend is closed');
    if (starting) throw new Error('Unobase: the backend is already served');
    ready = false;
    projectRoutes = routes;
    starting = (async () => {
      checkPublicRoutesExist(publicRoutes, projectRoutes());
      if (backend.sessions !== NO_SESSIONS) checkPublicRoutesOpen(publicRoutes, projectRoutes());
      for (const feature of features) await feature.start?.(backend);
      const server = await attach();
      const needsServer = features.find((feature) => feature.listening);
      if (!server && needsServer) throw new Error('Unobase: ' + needsServer.name + ' needs an HTTP server at startup');
      for (const feature of features) {
        if (server) await feature.listening?.(backend, server);
        await feature.ready?.(backend);
      }
    })();
    try {
      await starting;
      if (closing) throw new Error('Unobase: closed during startup');
      ready = true;
    } catch (e) {
      await close().catch(() => {});
      throw e;
    }
  };

  const serve = async (serveOptions: ServeOptions): Promise<RunningBackend> => {
    await startRuntime(serveOptions.routes, async () => {
      ownedServer = await serveOptions.listen(config.port);
      return ownedServer;
    });
    const port = (ownedServer!.address() as AddressInfo).port;
    log(`listening on port ${port}${features.length > 0 ? `, features: ${features.map((p) => p.name).join(', ')}` : ''}`);

    if (publicRoutes.length > 0) log(`routes without a login: [${publicRoutes.join(', ')}]`);

    if (options.handleSignals ?? true) {
      const stop = (signal: string) => {
        log(`${signal} received, stopping`);
        close().then(
          () => process.exit(0),
          (e: unknown) => {
            console.error(e);
            process.exit(1);
          },
        );
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      removeSignals = () => {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
      };
    }
    return Object.assign(unobase, { port, close });
  };

  const start: Unobase['start'] = async ({ server, routes = () => [] } = {}) => {
    await startRuntime(routes, async () => server);
  };
  const unobase: Unobase = Object.assign(backend, { handle, start, serve, close });
  return unobase;
}

/** Unique names, and what each feature needs comes before it. */
function checkFeatures(features: readonly Feature[]): void {
  const seen = new Set<string>();
  for (const feature of features) {
    if (seen.has(feature.name)) throw new Error(`Unobase: the ${feature.name} feature is in the list twice`);
    for (const needed of feature.needs ?? []) {
      if (!seen.has(needed)) {
        throw new Error(`Unobase: the ${feature.name} feature needs the ${needed} feature, before it in the list`);
      }
    }
    seen.add(feature.name);
  }
}

/** Paths of the backend itself open without a session: health, as deployment tools call it. */
const isHealthPath = (path: string) => path === '/actuator/health' || path.startsWith('/actuator/health/');

/** Errors, CORS, who is calling, the access rule, health; then the features' routes. */
function buildApp(backend: Backend, features: readonly Feature[], publicRoutes: readonly string[]): void {
  const { app, config, db } = backend;

  for (const feature of features) feature.first?.(backend);
  // Frontends on another origin (docs/deploy/README.md): before the login check, which preflight requests can't pass.
  if (config.cors.origins.length > 0) {
    app.use(cors(config.cors.origins));
  }
  for (const feature of features) feature.before?.(backend);

  // Who is calling: the user of the session token (header or cookie) or access token (external mode), or null.
  app.use(async (c, next) => {
    const session = await backend.sessions.session(readToken(c, config.auth.cookieName));
    // A Bearer token the backend refuses (expired, invalid, of a session that ended: docs/auth/authentication.md) is a 401,
    // not an anonymous call, so the client knows it was logged out. Not where a feature allows it (logging in again,
    // public files); nor for a stale cookie, which browsers keep sending: that one stays anonymous.
    if (!session && hasBearer(c) && !features.some((feature) => feature.allowsRefusedToken?.(c.req.path))) {
      throw ApiError.refusedToken();
    }
    c.set('user', session?.user ?? null);
    c.set('twoFactorPassed', session?.twoFactor ?? false);
    c.set('tokenRoles', session?.tokenRoles ?? null);
    await next();
  });

  // Access rule: login required, except on the features' open paths and the project's public routes. Without a feature
  // giving sessions (auth) nobody can log in: every request is anonymous, and the routes decide.
  const isPublic = (c: Context) => isPublicRoute(c.req, publicRoutes, () => backend.projectRoutes());
  if (backend.sessions !== NO_SESSIONS) {
    app.use(async (c, next) => {
      const path = c.req.path;
      if (!c.get('user') && !isHealthPath(path) && !features.some((feature) => feature.isOpen?.(path)) && !isPublic(c)) {
        throw ApiError.unauthorized();
      }
      await next();
    });
  }
  for (const feature of features) feature.guard?.(backend);

  // Spring Boot Actuator's path and body, which deployment tools know.
  app.get('/actuator/health', async (c) => {
    try {
      await db.sql`SELECT 1`;
      return c.json({ status: 'UP' });
    } catch {
      return c.json({ status: 'DOWN' }, 503);
    }
  });
  for (const feature of features) feature.routes?.(backend);

  // No route of the framework answered: the project's. The rule again, for its routes on a feature's open paths (a SQL
  // function moved to code, /rpc/<name>).
  if (backend.sessions !== NO_SESSIONS) {
    app.use(async (c, next) => {
      if (!c.get('user') && !isPublic(c)) {
        throw isFrameworks(c.req.path) ? ApiError.notFound('Not found') : ApiError.unauthorized();
      }
      await next();
    });
  }
  for (const feature of features) feature.last?.(backend);
}

/** A readable error when PostgreSQL can't be reached or refuses the login, or null for any other error. */
function connectionError(e: unknown, config: UnobaseConfig): Error | null {
  const code = (e as { code?: unknown }).code;
  const where = `PostgreSQL at ${config.db.host}:${config.db.port} (database '${config.db.name}', user '${config.db.user}')`;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN') {
    return new Error(`Unobase: cannot reach ${where}. Is it running? Locally: unobase up`, { cause: e });
  }
  if (code === '28P01' || code === '28000' || code === '3D000') {
    return new Error(`Unobase: ${where} refused the connection: ${(e as Error).message}`, { cause: e });
  }
  return null;
}

function log(message: string): void {
  console.log(`Unobase: ${message}`);
}

/**
 * The backend's config.yaml when createBackend names none: one folder above the script that started the process
 * (`backend/src/main.ts`, or a build's `backend/dist/main.js`), where `unobase backend-config` writes it
 * (`backend.config-dir: ../backend`). Without a script (a REPL): the working directory's.
 */
function defaultConfigFile(): string {
  const main = process.argv[1];
  return main ? join(dirname(dirname(resolve(main))), 'config.yaml') : join(process.cwd(), 'config.yaml');
}
