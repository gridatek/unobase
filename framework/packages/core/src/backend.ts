import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { addressForLimits } from './address.ts';
import { ConfigError, devModeWarning, type Env, loadConfig, type UnobaseConfig } from './config.ts';
import { cors } from './cors.ts';
import { createDb, createOwnConnection, type Db, type Sql } from './db.ts';
import { DOCS } from './docs.ts';
import { ApiError, createErrorHandler, requestName } from './errors.ts';
import { Context } from './http/context.ts';
import { type RouteInfo, Router } from './http/router.ts';
import { connectionMessage, watchConnections } from './log.ts';
import { type CurrentUserFunctions, currentUserFunctions, runAsCaller } from './context.ts';
import { checkOwnPaths, checkPublicRoutes, checkPublicRoutesExist, checkPublicRoutesOpen, isPublicRoute } from './public-routes.ts';
import { verifyDatabase } from './migrations/check.ts';
import { checkOptions } from './options.ts';
import { codeSettingsProblems, fileSettings, runtimeVariables } from './settings.ts';
import { type Texts, translatedTexts } from './translations.ts';
import { type SqlFunctions, sqlFunctions } from './sql-functions.ts';
import { describeRequest, hideAddress, loadOpenTelemetry, numberRequest, recordingErrors } from './telemetry.ts';
import { callerState, type Sessions } from './sessions.ts';
import { hasBearer, readToken } from './tokens.ts';

/**
 * The backend while it is built, `ub` once it is: who is calling, the functions of SQL's `ub`, the database, and what the
 * features share. Each package adds optional fields such as `jobs`, `storage` and `functions`.
 * A field is present when the corresponding feature is installed.
 */
export interface FeatureContext extends CurrentUserFunctions, SqlFunctions {
  config: UnobaseConfig;
  db: Db;
  /**
   * The texts of `name` in `emails/translations/` (docs/features/translations.md), for a page or an email the backend writes: in
   * this locale (`fr-CA`, then `fr`), else in `default-locale`. `values` replace their `{{ … }}`. They are texts: the
   * template engine escapes them.
   */
  texts(name: string, locale: string | null | undefined, values?: Readonly<Record<string, string | number>>): Texts;
  /** The names of the backend's features: what one serves may depend on another being there. */
  features: ReadonlySet<string>;
  /**
   * Features register routes using standard requests and responses. The host app registers its own routes.
   */
  app: Router;
  /**
   * Finds a token's session: the auth feature's. Without it there is none: every request is anonymous, and the access
   * rule (login required except on open paths) is off.
   */
  sessions: Sessions;
  /** Sessions that end: the auth feature reports them; features that keep connections open (realtime) close theirs. */
  sessionEvents: SessionEvents;
  /** Better Auth's endpoints, for the API's documentation: the auth feature's. */
  authEndpoints?: () => Promise<DescribedEndpoints>;
  /** Writes a line to the log, after `Unobase: `. */
  log(message: string): void;
}

/** Endpoints as OpenAPI describes them (docs/database/openapi.md). */
export interface DescribedEndpoints {
  /** Their sections. */
  tags: string[];
  paths: Record<string, unknown>;
  schemas: Record<string, unknown>;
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
  setup?(backend: FeatureContext): void | Promise<void>;
  /** Middleware before CORS. */
  first?(backend: FeatureContext): void;
  /** Middleware after CORS, before the session is read. */
  before?(backend: FeatureContext): void;
  /** Middleware after the session and the access rule: `c.user` is known. */
  guard?(backend: FeatureContext): void;
  /** The feature's routes. */
  routes?(backend: FeatureContext): void;
  /**
   * Once the project's routes are known, before listening: starting listeners, reading keys. May refuse to start
   * (throw).
   */
  start?(backend: FeatureContext): void | Promise<void>;
  /** Background work that also runs without an HTTP server. */
  ready?(backend: FeatureContext): void | Promise<void>;
  /** Attach to the application's HTTP server before it listens. */
  listening?(backend: FeatureContext, server: HttpServer): void | Promise<void>;
  /** Stops what the feature started: sockets, workers. Requests in progress still run. */
  stop?(backend: FeatureContext): void | Promise<void>;
  /** Releases what requests in progress still used (its own connections), just before the database closes. */
  close?(backend: FeatureContext): void | Promise<void>;
}

/** Sessions that end (logout, or the login server's notice), for whoever keeps connections open for them. */
class SessionEvents {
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

export interface UnobaseOptions {
  /**
   * The backend's config.yaml (docs/get-started/backend.md), which `unobase backend-config` writes from the project's
   * unobase.yaml: one environment's settings, `${…}` taken from the environment variables. Never unobase.yaml itself.
   * It includes email templates. `unobase build` copies emails/translations/ beside it.
   * Not given (nor `settings`): the config.yaml one folder above the script that started the process, where
   * `unobase backend-config` writes it: `backend/config.yaml` for `backend/src/main.ts` (or a build's
   * `backend/dist/main.js`), wherever it runs from.
   */
  config?: string;
  /**
   * Settings given in code, by key as config.yaml has them (`{ port: '0' }`), over the file's; without a
   * file, all of them (tests). A key that isn't a setting is refused.
   */
  settings?: Env;
  /** Where `${…}`, `UB_ENV` and `UB_DEV_MODE` are read: `process.env` by default. No other variable is read. */
  env?: Env;
  /** The backend's features, e.g. `[auth(), rpc(), storage()]`. None: health and the project's routes only. */
  features?: readonly Feature[];
  /**
   * The project's own routes visitors may call without a login, as their routes write them: `['/api/webhook',
   * '/api/products/:id']`, every method of each. Any other route of the project answers them 401.
   */
  publicRoutes?: readonly string[];
}

const OPTIONS: Record<keyof UnobaseOptions, true> = {
  config: true,
  settings: true,
  env: true,
  features: true,
  publicRoutes: true,
};

/** Where a request goes: the framework's response, or the project's app. */
export type Handled =
  | { response: Response }
  | {
      response: null;
      /** Runs the project's app for it: `ub` knows who is calling in there. */
      run<T>(app: () => T): T;
      /** Headers for the project's response (CORS). */
      headers: Headers;
    };

/** What the adapter knows of a request besides the request itself. */
interface RequestInfo {
  /** The caller's IP address. */
  remoteAddress?: string;
  /** The address as it was sent (`/a/./b?c`), when the framework routes it so; the request's `URL` is cleaned. */
  sent?: string;
}

/** A configured runtime, `ub` in a backend's code. HTTP adapters supply routes and the server when starting it. */
export interface Unobase extends FeatureContext {
  /**
   * Runs the framework's middleware and routes: CORS, who is calling, the access rule, the features' routes. Errors are
   * answered here. Null response: the request is the project's.
   */
  handle(request: Request, info?: RequestInfo): Promise<Handled>;
  /** Validate routes and start features without listening or taking ownership of the application's server. */
  start(server?: HttpServer): Promise<void>;
  /**
   * Stops the features' sockets and workers, which would keep the server open, and refuses new requests (503). The
   * database stays, for the requests in progress. An application-owned server stays open.
   */
  stop(): Promise<void>;
  /** {@link stop}, then closes the database: once the server has closed, its requests answered. */
  close(): Promise<void>;
}

/** Configure features for a worker or framework adapter. No server or process signal handlers are installed. */
export function createUnobase(options: UnobaseOptions = {}): Promise<Unobase> {
  return createRuntime(options, () => []);
}

/** Adapters supply a lazy route list so startup sees every application route. */
export async function createRuntime(options: UnobaseOptions, projectRoutes: () => RouteInfo[]): Promise<Unobase> {
  checkOptions('createUnobase', options, OPTIONS);
  await loadOpenTelemetry();
  const features = options.features ?? [];
  checkFeatures(features);
  checkPublicRoutes(options.publicRoutes);
  const publicRoutes = options.publicRoutes ?? [];
  const env = options.env ?? process.env;
  let file = options.config;
  if (file === undefined && options.settings === undefined) {
    file = defaultConfigFile();
    if (!existsSync(file)) {
      const environment = env['UB_ENV'] || 'local';
      const command = `npx unobase backend-config${environment === 'local' ? '' : ` --env ${environment}`}`;
      throw new ConfigError([
        `createUnobase: no config.yaml at ${file}, one folder above the backend's main script: ${command} writes it (or config names another)`,
      ]);
    }
  }
  // By key, as config.yaml has them: a typo is refused, not ignored.
  const named = codeSettingsProblems(options.settings ?? {});
  if (named.length > 0) throw new ConfigError(named);
  const config = loadConfig(
    runtimeVariables(env),
    {
      ...(file !== undefined ? fileSettings(resolve(file), env) : {}),
      ...options.settings,
    },
    { auth: features.some((feature) => feature.name === 'auth') },
  );
  const db = createDb(config.db, config.storage.publicUrl, config.backendUrl);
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

  const healthPool = createOwnConnection(config.db, 'unobase-health');
  const unwatch = watchConnections(config);
  const backend: FeatureContext = {
    ...currentUserFunctions(db.sql),
    ...sqlFunctions(db, config),
    config,
    db,
    texts: (name, locale, values) => translatedTexts(config, name, locale, values),
    features: new Set(features.map((feature) => feature.name)),
    app: new Router(),
    sessions: NO_SESSIONS,
    sessionEvents: new SessionEvents(),
    log,
  };
  const started: Feature[] = [];
  let starting: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  // One broken hook must not leak the others, nor the pool.
  const errors: unknown[] = [];
  const run = async (hook: 'stop' | 'close'): Promise<void> => {
    for (const feature of [...started].reverse()) {
      try {
        await feature[hook]?.(backend);
      } catch (error) {
        errors.push(error);
      }
    }
  };
  const report = () => {
    if (errors.length) throw new AggregateError([...errors], 'Unobase: shutdown failed');
  };
  const stopFeatures = () => run('stop').then(report);
  // A concurrent stop waits for the startup hook in progress.
  const stop = (): Promise<void> => (stopping ??= starting ? starting.then(stopFeatures, stopFeatures) : stopFeatures());
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      await stop().catch(() => {}); // its errors: reported below
      await run('close');
      await Promise.all([db.close(), healthPool.end({ timeout: 0 })]);
      unwatch();
      report();
    })());

  try {
    for (const feature of features) {
      await feature.setup?.(backend);
      started.push(feature);
    }
    buildApp(backend, features, (c) => isPublicRoute(c.req, publicRoutes, projectRoutes), healthPool);
  } catch (e) {
    const error = await startupError(e, db, config);
    await close().catch(() => {});
    throw error;
  }

  const onError = createErrorHandler(config.devMode);
  const addressOf = addressForLimits(config.clientAddressHeader, log);
  let ready = false;
  let forgotten = false;

  const handle = async (request: Request, info: RequestInfo = {}): Promise<Handled> => {
    hideAddress(request);
    if (!ready || stopping) {
      if (!starting && !stopping && !forgotten) {
        forgotten = true;
        console.warn(
          `Unobase: a request came before \`await ub.start()\`: every one gets a 503 until then. It goes after the routes, before listening (${DOCS}/get-started/backend.md#native-startup)`,
        );
      }
      return { response: Response.json({ error: 'unavailable', message: 'Backend is not running' }, { status: 503 }) };
    }
    const c = new Context(request, config.maxBodySizeKb * 1024, info.remoteAddress, info.sent);
    c.state.address = () => addressOf(c);
    const reads = ['GET', 'HEAD', 'QUERY'].includes(c.req.method);
    if (!reads) c.state.sent = () => ({ to: `${c.req.method} ${c.req.path}${c.req.url.search}`, key: c.req.header('Idempotency-Key') });
    // Nobody waits for what it reads: stopped. A change isn't: its code may have done a part of it elsewhere (a payment).
    const signal = reads ? request.signal : undefined;
    const limits = { timeoutSeconds: config.functionTimeoutSeconds, signal, name: requestName({ method: c.req.method, url: c.req.path }) };
    const run = <T>(work: () => T): T => runAsCaller(db, c.state, limits, work);
    c.state.requestId = requestNumber(c.req.header('X-Request-Id'));
    c.header('X-Request-Id', c.state.requestId);
    numberRequest(c.state.requestId);
    // The framework's routes too: they call the project's code (the emails of Better Auth's plugins).
    const response = await run(() => backend.app.dispatch(c, recordingErrors(onError)));
    if (response) describeRequest(c);
    return response ? { response } : { response: null, run, headers: c.headers };
  };

  const start: Unobase['start'] = async (server) => {
    if (stopping) throw new Error('Unobase: the backend is closed');
    if (starting) throw new Error('Unobase: the runtime is already started');
    starting = (async () => {
      const routes = projectRoutes();
      checkOwnPaths(routes, (method, path) => backend.app.answers(method, path));
      checkPublicRoutesExist(publicRoutes, routes);
      if (backend.sessions !== NO_SESSIONS) checkPublicRoutesOpen(publicRoutes, routes);
      for (const feature of features) await feature.start?.(backend);
      const needsServer = features.find((feature) => feature.listening);
      if (!server && needsServer) {
        throw new Error(
          `Unobase: ${needsServer.name} needs the HTTP server: create it, then await ub.start(server), then ` +
            `server.listen(…) (${DOCS}/get-started/backend.md#native-startup)`,
        );
      }
      for (const feature of features) {
        if (server) await feature.listening?.(backend, server);
        await feature.ready?.(backend);
      }
    })();
    try {
      await starting;
      if (stopping) throw new Error('Unobase: closed during startup');
      if (features.length) log('features: ' + features.map((feature) => feature.name).join(', '));
      if (publicRoutes.length) log('routes without a login: [' + publicRoutes.join(', ') + ']');
      ready = true;
    } catch (e) {
      const error = await startupError(e, db, config);
      await close().catch(() => {});
      throw error;
    }
  };

  return Object.assign(backend, { handle, start, stop, close });
}

/** A number for a request: the one its proxy gave, if it can go in a line of the log, else a new one. Short: people copy it. */
function requestNumber(given = ''): string {
  return /^[\w.:+/=-]{8,128}$/.test(given) ? given : randomUUID().slice(-12);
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

/** Open without a session: deployment tools call it. */
const HEALTH = '/api/health';

/** How long the database has to answer it: less than the tools that call it wait. */
const HEALTH_TIMEOUT_MS = 3000;

/** Errors, CORS, who is calling, the access rule, health; then the features' routes. */
function buildApp(backend: FeatureContext, features: readonly Feature[], isPublic: (c: Context) => boolean, healthPool: Sql): void {
  const { app, config, db } = backend;

  for (const feature of features) feature.first?.(backend);
  // Frontends on another origin (docs/deploy/README.md): before the login check, which preflight requests can't pass.
  if (config.cors.origins.length > 0) {
    app.use(cors(config.cors.origins));
  }
  for (const feature of features) feature.before?.(backend);

  // Who is calling: the user of the session token (header or cookie) or access token (external mode), or null.
  app.use(async (c, next) => {
    const token = readToken(c, config);
    const allowsRefused = features.some((feature) => feature.allowsRefusedToken?.(c.req.path));
    // The cookies too, when the session is theirs: Better Auth has more than one.
    const headers = new Headers(c.req.raw.headers);
    if (!token || hasBearer(c)) headers.delete('Cookie');
    // Not where a refused token is allowed: an API key would be refused there.
    const session = await backend.sessions.session(token, allowsRefused ? undefined : headers);
    // A Bearer token the backend refuses (expired, invalid, of a session that ended: docs/auth/authentication.md) is a 401,
    // not an anonymous call, so the client knows it was logged out. Not where a feature allows it (logging in again,
    // public files); nor for a stale cookie, which browsers keep sending: that one stays anonymous.
    if (!session && hasBearer(c) && !allowsRefused) {
      throw ApiError.refusedToken();
    }
    Object.assign(c.state, callerState(session));
    if (!hasBearer(c)) for (const cookie of session?.cookies ?? []) c.header('Set-Cookie', cookie, { append: true });
    await next();
  });

  // Access rule: login required, except on the features' open paths and the project's public routes. Without a feature
  // giving sessions (auth) nobody can log in: every request is anonymous, and the routes decide.
  if (backend.sessions !== NO_SESSIONS) {
    app.use(async (c, next) => {
      const path = c.req.path;
      if (!c.get('user') && path !== HEALTH && !features.some((feature) => feature.isOpen?.(path)) && !isPublic(c)) {
        throw ApiError.unauthorized();
      }
      await next();
    });
  }
  for (const feature of features) feature.guard?.(backend);

  app.get('/api/health', async (c) => {
    // Not only refused: a database that stopped answering too. Its limit also cancels a check waiting for a connection.
    const limit = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
    const late = new Promise<false>((resolve) => limit.addEventListener('abort', () => resolve(false), { once: true }));
    // Its own connection, as every other may be held by a call; or one of theirs, when the database has none left for it.
    const answers = Promise.any([healthPool`SELECT 1`.signal(limit), db.sql`SELECT 1`.signal(limit)]).then(
      () => true,
      () => false,
    );
    return (await Promise.race([answers, late])) ? c.json({ status: 'UP' }) : c.json({ status: 'DOWN' }, 503);
  });
  for (const feature of features) feature.routes?.(backend);

  // No route of the framework answered: the project's. The rule again: a feature's open path is the framework's.
  if (backend.sessions !== NO_SESSIONS) {
    app.use(async (c, next) => {
      if (!c.get('user') && !isPublic(c)) throw ApiError.notFound('Not found');
      await next();
    });
  }
}

/** A readable error when PostgreSQL can't be reached or refuses the connection, or null for any other error. */
function connectionError(e: unknown, config: UnobaseConfig): Error | null {
  const message = connectionMessage(e, config);
  return message === null ? null : new Error(`Unobase: ${message}`, { cause: e });
}

/** Why a feature didn't start: the database, when it is what doesn't answer, not another server (S3, the login server). */
async function startupError(e: unknown, db: Db, config: UnobaseConfig): Promise<unknown> {
  if (!connectionError(e, config)) return e;
  return db.sql`SELECT 1`.then(
    () => e,
    (cause: unknown) => connectionError(cause, config) ?? e,
  );
}

function log(message: string): void {
  console.log(`Unobase: ${message}`);
}

/**
 * The backend's config.yaml when createUnobase names none: one folder above the script that started the process
 * (`backend/src/main.ts`, or a build's `backend/dist/main.js`), where `unobase backend-config` writes it
 * (its `config-dir: ../backend`). Without a script (a REPL): the working directory's.
 */
function defaultConfigFile(): string {
  const main = process.argv[1];
  return main ? join(dirname(dirname(resolve(main))), 'config.yaml') : join(process.cwd(), 'config.yaml');
}
