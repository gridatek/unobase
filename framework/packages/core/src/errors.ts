import { STATUS_CODES } from 'node:http';

import { DOCS } from './docs.ts';
import type { Context } from './http/context.ts';
import { errorText, isBusy, saysUnavailable, unavailable } from './log.ts';
import { currentRequestId, ofRequest } from './running.ts';

/** An error returned to the client as `{"error": code, "message": message}`. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** After how many seconds to try again, of {@link ApiError.tooManyRequests}. */
  retryAfter?: number;
  /** The log has a line about it, with the request's number: the answer has the number too. */
  logged = false;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }

  /** Native HTTP error handlers (including Fastify). */
  get statusCode(): number {
    return this.status;
  }

  static badRequest(code: string, message: string): ApiError {
    return new ApiError(400, code, message);
  }

  static notFound(message: string): ApiError {
    return new ApiError(404, 'not_found', message);
  }

  static unauthorized(): ApiError {
    return new ApiError(401, 'unauthorized', 'Not logged in');
  }

  /** A 429, with how long to wait. */
  static tooManyRequests(seconds: number): ApiError {
    const [n, unit] = seconds < 120 ? [seconds, 'second'] : seconds < 7200 ? [Math.ceil(seconds / 60), 'minute'] : [Math.ceil(seconds / 3600), 'hour'];
    const error = new ApiError(429, 'too_many_requests', `Too many calls: try again in ${n} ${unit}${n === 1 ? '' : 's'}`);
    error.retryAfter = seconds;
    return error;
  }

  /** A Bearer token the backend refuses: expired, invalid, for another app, or of a session that ended. */
  static refusedToken(): ApiError {
    return new ApiError(401, 'unauthorized', 'Your session ended or the token is invalid: log in again');
  }
}

/** The JSON body of every error. */
export interface ErrorBody {
  error: string;
  message: string;
  /** The constraint that refused a value (SQLSTATE `23…`), when PostgreSQL names one. */
  constraint?: string;
  /** Too many calls: after how many seconds to try again. */
  retryAfter?: number;
  /** The request's number, when the log has a line about this error: the answer doesn't say why. */
  requestId?: string;
}

/** What an unknown path answers, with a 404: the framework's, and the project app's through its adapter's handler. */
export const NOT_FOUND_BODY: Readonly<ErrorBody> = { error: 'not_found', message: 'Not found' };

/** The error body for a status and code. */
export function errorBody(c: Context, status: number, code: string, message: string): Response {
  return c.json({ error: code, message } satisfies ErrorBody, status);
}

/**
 * Turns errors into JSON responses. PostgreSQL errors are mapped by SQLSTATE so that
 * SQL functions can signal client errors:
 *
 * - `42501` (insufficient privilege, raised by RLS or a function): 403 `forbidden`
 * - `P0001` (`RAISE EXCEPTION`): 400 `function_error`
 * - `P0002` (no data found: raised with this code, or `INTO STRICT` without a row): 404 `not_found`
 * - `23505` (a unique constraint: the value is already there) and `23P01` (an exclusion constraint: an overlapping
 *   booking): 409 `conflict`
 * - `22…` (bad data) and the other `23…` (constraint violation): 400 `invalid_input`; not `22012` (a division by zero):
 *   the SQL's mistake, not the caller's
 * - a code of the project's own (`USING ERRCODE = 'SH001'`, in a class PostgreSQL doesn't use): 400, the code itself
 * - no database (it doesn't answer, refuses, or no connection was free in time): 503 `unavailable`, logged once a minute
 * - `57014` from PostgreSQL's own check (statement_timeout): 504 `timeout`, logged with its query
 * - anything else: 500 `internal_error`, logged. The message is the real error in dev mode, `Internal error` otherwise.
 *
 * Logged with the request's number, which the answer has in `requestId`.
 *
 * A constraint's error (`23…`) has its name in `constraint`, when PostgreSQL gives one (not for not null). Never the
 * DETAIL: it may hold the whole row.
 */
export function createErrorHandler(devMode: boolean): (e: unknown, c: Context) => Response {
  return (e, c) => {
    const { status, body } = errorJson(e, devMode, { method: c.req.method, url: c.req.path });
    return c.json(body, status);
  };
}

/**
 * The status and body of an error, as {@link createErrorHandler} answers it: for the adapters' error handlers too. The
 * errors of a framework and its packages keep their `status` (or `statusCode`): 4xx, the caller's mistake (a body that
 * isn't JSON, too large), with their message; 5xx, logged, with their message only when they say that it is for the
 * caller (`expose`, Hono's HTTPException). `request`: named in the log. `log`: the app's own logger, if it has one.
 */
export function errorJson(error: unknown, devMode: boolean, request: LoggedRequest, log: ErrorLog = CONSOLE): { status: number; body: ErrorBody } {
  const e = error instanceof Error ? error : new Error(String(error));
  const json = (status: number, code: string, message: string) => ({ status, body: { error: code, message } });
  /** The answer to an error that the log says more of. */
  const logged = (status: number, code: string, message: string): { status: number; body: ErrorBody } => {
    const id = currentRequestId();
    return { status, body: { error: code, message, ...(id !== undefined && { requestId: id }) } };
  };
  if (e instanceof ApiError) {
    const { status, body } = (e.logged ? logged : json)(e.status, e.code, e.message);
    return { status, body: e.retryAfter === undefined ? body : { ...body, retryAfter: e.retryAfter } };
  }
  const gone = unavailable(e);
  if (gone) {
    saysUnavailable(gone, requestName(request));
    return json(503, 'unavailable', `${isBusy(gone) ? 'Too many calls at once' : "The database doesn't answer"}: try again in a moment`);
  }
  const state = postgresState(e);
  if (state === '42501') {
    return json(403, 'forbidden', e.message || 'Forbidden');
  }
  if (state === 'P0001') {
    return json(400, 'function_error', e.message);
  }
  if (state === 'P0002') {
    return json(404, 'not_found', e.message);
  }
  if (state?.startsWith('23')) {
    const taken = state === '23505' || state === '23P01';
    const { status, body } = taken ? json(409, 'conflict', e.message) : json(400, 'invalid_input', e.message);
    const name = (e as { constraint_name?: unknown }).constraint_name;
    return { status, body: typeof name === 'string' && name ? { ...body, constraint: name } : body };
  }
  if (state?.startsWith('22') && state !== '22012') {
    return json(400, 'invalid_input', e.message);
  }
  if (state !== null && isOwnCode(state)) {
    return json(400, state, e.message);
  }
  // PostgreSQL's own check, not a function's RAISE.
  const { routine, query, expose, syscall } = e as { routine?: unknown; query?: unknown; expose?: unknown; syscall?: unknown };
  if (state === '57014' && routine === 'ProcessInterrupts') {
    log.warn(
      `Unobase: ${requestName(request)}${ofRequest()}: a query took too long and was stopped: ${String(query)}\n` +
        `  (backend.function-timeout-seconds, or its own statement_timeout): make it faster, or a background job (${DOCS}/features/jobs.md)`,
    );
    return logged(504, 'timeout', 'The query took too long: it was stopped, and changed nothing');
  }
  const status = httpStatus(e) ?? 500;
  const text = status === 413 ? 'The request body is too large' : (STATUS_CODES[status] ?? 'Error');
  if (status < 500) {
    // A file that isn't there: its message is its path on the server.
    const internal = typeof syscall === 'string' || expose === false;
    return json(status, CODES[status] ?? 'http_error', (internal && !devMode ? '' : e.message) || text);
  }
  log.error(`Unobase: ${requestName(request)} failed${ofRequest()}`, e);
  // Dev mode shows the cause to help debugging; otherwise internals are never sent to the client.
  if (status === 500) return logged(500, 'internal_error', devMode ? e.message || String(e) : 'Internal error');
  const exposed = devMode || expose === true || 'getResponse' in e;
  return logged(status, CODES[status] ?? 'http_error', (exposed ? e.message : '') || text);
}

/** Where errors are written. */
export type ErrorLog = { error(message: string, error: Error): void; warn(message: string): void };

const CONSOLE: ErrorLog = {
  error: (message, error) => console.error(`${message}: ${errorText(error)}`),
  warn: (message) => console.warn(message),
};

/** A request, as Node and its frameworks have it: `originalUrl` in an app mounted in another. */
export type LoggedRequest = { method?: string | undefined; url?: string | undefined; originalUrl?: string | undefined };

/** For the log: `GET /api/orders`. Without the query, which may have what isn't for a log (a token, an address). */
export function requestName({ method, url, originalUrl }: LoggedRequest): string {
  return `${method} ${(originalUrl ?? url ?? '').split('?')[0]}`;
}

/** The codes of the frameworks' own errors, by status. */
const CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  413: 'payload_too_large',
  429: 'too_many_requests',
  503: 'unavailable',
  504: 'timeout',
};

/** The status of a framework's error (`status` or `statusCode`, 4xx or 5xx), or null. */
function httpStatus(e: Error): number | null {
  const { status, statusCode } = e as { status?: unknown; statusCode?: unknown };
  const value = typeof status === 'number' ? status : statusCode;
  return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value < 600 ? value : null;
}

/**
 * The classes of PostgreSQL's SQLSTATEs (their first two characters): its errcodes.txt, which endpoints.it.ts compares.
 * Their errors are PostgreSQL's, not a message the project wrote for its users.
 */
export const POSTGRES_CLASSES: ReadonlySet<string> = new Set(
  (
    '00 01 02 03 08 09 0A 0B 0F 0L 0P 0Z 10 20 21 22 23 24 25 26 27 28 2B 2D 2F 34 38 39 3B 3D 3F 40 42 44 53 54 55 57 58 ' +
    'F0 HV P0 XX'
  ).split(' '),
);

/** Whether a SQLSTATE is not PostgreSQL's: a `RAISE` of the project (or of an extension) gave it, with its message. */
function isOwnCode(state: string): boolean {
  return /^[0-9A-Z]{5}$/.test(state) && !POSTGRES_CLASSES.has(state.slice(0, 2));
}

/** The SQLSTATE of an error raised by PostgreSQL (postgres.js PostgresError), or null. */
function postgresState(e: Error): string | null {
  if (e.name !== 'PostgresError') {
    return null;
  }
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

/**
 * Whether a rule of the project (who may use a channel, read a file) says no by an error: `ub.hasRoleOrThrow()`, and in
 * SQL `ub.has_role_or_throw()` or a RAISE like it: not a table the rule may not read.
 */
export function isRefusal(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 403;
  const { code, routine } = (e ?? {}) as { code?: unknown; routine?: unknown };
  return code === '42501' && routine === 'exec_stmt_raise';
}
