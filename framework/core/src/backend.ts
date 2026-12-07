import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { serve } from '@hono/node-server';
import { Hono } from 'hono';

import { type Env, loadConfig, type UnobaseConfig } from './config.ts';
import type { UnobaseEnv } from './context.ts';
import { cors } from './cors.ts';
import { createDb, type Db } from './db.ts';
import { ApiError, createErrorHandler, errorBody } from './errors.ts';
import { verifyDatabase } from './migrations/check.ts';
import type { Sessions } from './sessions.ts';
import { hasBearer, readToken } from './tokens.ts';

/**
 * A running backend's shared parts, given to every piece and to the project's `configure`. Each piece's package adds
 * what it creates (`jobs`, `store`, `functions`…) to this interface, optional: present when the piece is used.
 */
export interface Backend {
  config: UnobaseConfig;
  db: Db;
  /** The HTTP app: the pieces' routes, then the project's own. */
  app: Hono<UnobaseEnv>;
  /**
   * Finds a token's session: the auth piece's. Without it there is none: every request is anonymous, and the access
   * rule (login required except on open paths) is off.
   */
  sessions: Sessions;
  /** Sessions that end: the auth piece reports them; pieces that keep connections open (realtime) close theirs. */
  sessionEvents: SessionEvents;
  /** Writes a line to the log, after `Unobase: `. */
  log(message: string): void;
}

/**
 * A part of the backend in its own package (docs/architecture.md, "The backend"): `auth()`, `rpc()`, `storage()`…
 * Every hook is optional; they run in the list's order (`stop` in reverse), each phase for every piece before the next.
 */
export interface Piece {
  /** Its name, e.g. `auth`: in logs and errors. */
  readonly name: string;
  /** The pieces it needs, earlier in the list (e.g. email needs jobs). */
  readonly needs?: readonly string[];
  /** Paths open without a session. The access rule: every other path requires a logged-in user (401). */
  isOpen?(path: string): boolean;
  /** Paths where a refused Bearer token makes the request anonymous instead of a 401 (e.g. logging in again). */
  allowsRefusedToken?(path: string): boolean;
  /** Creates the piece's parts and puts them on `backend`, before any route. May refuse to start (throw). */
  setup?(backend: Backend): void | Promise<void>;
  /** Middleware before CORS. */
  first?(backend: Backend): void;
  /** Middleware after CORS, before the session is read. */
  before?(backend: Backend): void;
  /** Middleware after the session and the access rule: `c.get('user')` is known. */
  guard?(backend: Backend): void;
  /** The piece's routes. */
  routes?(backend: Backend): void;
  /** After the project's routes, before listening: starting listeners, reading keys. May refuse to start (throw). */
  start?(backend: Backend): void | Promise<void>;
  /** Once the HTTP server listens: WebSockets on it, workers. */
  listening?(backend: Backend, server: HttpServer): void | Promise<void>;
  /** Stops what the piece started. */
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

/** No auth piece: no session for any token. */
const NO_SESSIONS: Sessions = { session: async () => null };

export interface StartOptions {
  /** Defaults to `process.env`. */
  env?: Env;
  /** The project's local defaults, used when a variable is unset (see {@link loadConfig}). */
  defaults?: Env;
  /** The backend's pieces, e.g. `[auth(), rpc(), storage()]`. None: health and the project's routes only. */
  pieces?: readonly Piece[];
  /** Adds the project's own routes, and its job handlers (`backend.jobs`, docs/jobs.md). */
  configure?: (app: Hono<UnobaseEnv>, backend: Backend) => void | Promise<void>;
  /** Stop cleanly on SIGINT and SIGTERM. Default true. */
  handleSignals?: boolean;
}

export interface RunningBackend extends Backend {
  /** The port actually listened on (useful with `UB_BACKEND_PORT=0`). */
  port: number;
  /** Stops accepting requests and the pieces, then closes the database pool. */
  close(): Promise<void>;
}

/**
 * Starts a Unobase backend with its pieces: reads the configuration, checks the database is up to date (it never
 * migrates, see docs/migrations.md), then listens. Rejects without listening if the check or a piece fails.
 */
export async function start(options: StartOptions = {}): Promise<RunningBackend> {
  const pieces = options.pieces ?? [];
  checkPieces(pieces);
  const config = loadConfig(options.env ?? process.env, options.defaults, {
    auth: pieces.some((piece) => piece.name === 'auth'),
  });
  const db = createDb(config.db);
  log(`dev mode = ${config.devMode ? 'on' : 'off'}, environment = ${config.environment}`);

  try {
    const applied = await verifyDatabase(db.sql, config.db.location, config.environment);
    log(`database is up to date (${applied} migrations applied)`);
  } catch (e) {
    await db.close();
    throw connectionError(e, config) ?? e;
  }
  for (const warning of config.warnings) {
    log(`warning: ${warning}`);
  }

  const app = new Hono<UnobaseEnv>();
  const backend: Backend = { config, db, app, sessions: NO_SESSIONS, sessionEvents: new SessionEvents(), log };
  const started: Piece[] = [];
  const stopPieces = async () => {
    for (const piece of [...started].reverse()) await piece.stop?.(backend);
  };

  let server: ReturnType<typeof serve>;
  try {
    for (const piece of pieces) {
      await piece.setup?.(backend);
      started.push(piece);
    }
    buildApp(backend, pieces);
    await options.configure?.(app, backend);
    for (const piece of pieces) await piece.start?.(backend);
    server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const s = serve({ fetch: app.fetch, port: config.port }, () => resolve(s));
      s.once('error', reject);
    });
  } catch (e) {
    await stopPieces().catch(() => {});
    await db.close();
    throw e;
  }
  for (const piece of pieces) await piece.listening?.(backend, server as unknown as HttpServer);
  const port = (server.address() as AddressInfo).port;
  log(`listening on port ${port}${pieces.length > 0 ? `, pieces: ${pieces.map((p) => p.name).join(', ')}` : ''}`);

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      // Running jobs finish first (or are left to their lease); open streams would keep the server from closing.
      await stopPieces();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    })());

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
  }

  return Object.assign(backend, { port, close });
}

/** Unique names, and what each piece needs comes before it. */
function checkPieces(pieces: readonly Piece[]): void {
  const seen = new Set<string>();
  for (const piece of pieces) {
    if (seen.has(piece.name)) throw new Error(`Unobase: the ${piece.name} piece is in the list twice`);
    for (const needed of piece.needs ?? []) {
      if (!seen.has(needed)) {
        throw new Error(`Unobase: the ${piece.name} piece needs the ${needed} piece, before it in the list`);
      }
    }
    seen.add(piece.name);
  }
}

/** Paths of the backend itself open without a session: health, as deployment tools call it. */
const isHealthPath = (path: string) => path === '/actuator/health' || path.startsWith('/actuator/health/');

/** Errors, CORS, who is calling, the access rule, health; then the pieces' routes. */
function buildApp(backend: Backend, pieces: readonly Piece[]): void {
  const { app, config, db } = backend;
  app.onError(createErrorHandler(config.devMode));
  app.notFound((c) => errorBody(c, 404, 'not_found', 'Not found'));

  for (const piece of pieces) piece.first?.(backend);
  // Frontends on another origin (docs/deployment.md): before the login check, which preflight requests can't pass.
  if (config.cors.origins.length > 0) {
    app.use('*', cors(config.cors.origins));
  }
  for (const piece of pieces) piece.before?.(backend);

  // Who is calling: the user of the session token (header or cookie) or access token (external mode), or null.
  app.use('*', async (c, next) => {
    const session = await backend.sessions.session(readToken(c, config.auth.cookieName));
    // A Bearer token the backend refuses (expired, invalid, of a session that ended: docs/authentication.md) is a 401,
    // not an anonymous call, so the client knows it was logged out. Not where a piece allows it (logging in again,
    // public files); nor for a stale cookie, which browsers keep sending: that one stays anonymous.
    if (!session && hasBearer(c) && !pieces.some((piece) => piece.allowsRefusedToken?.(c.req.path))) {
      throw ApiError.refusedToken();
    }
    c.set('user', session?.user ?? null);
    c.set('twoFactorPassed', session?.twoFactor ?? false);
    c.set('tokenRoles', session?.tokenRoles ?? null);
    await next();
  });

  // Access rule: login required, except on open paths. Without a piece giving sessions (auth) nobody can log in: every
  // request is anonymous, and the routes decide.
  if (backend.sessions !== NO_SESSIONS) {
    app.use('*', async (c, next) => {
      const path = c.req.path;
      if (!c.get('user') && !isHealthPath(path) && !pieces.some((piece) => piece.isOpen?.(path))) {
        throw ApiError.unauthorized();
      }
      await next();
    });
  }
  for (const piece of pieces) piece.guard?.(backend);

  // Spring Boot Actuator's path and body, which deployment tools know.
  app.get('/actuator/health', async (c) => {
    try {
      await db.sql`SELECT 1`;
      return c.json({ status: 'UP' });
    } catch {
      return c.json({ status: 'DOWN' }, 503);
    }
  });
  for (const piece of pieces) piece.routes?.(backend);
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
