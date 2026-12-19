import type { Context } from './http/context.ts';

/** An error returned to the client as `{"error": code, "message": message}`. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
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
}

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
 * - `22…` (bad data) and the other `23…` (constraint violation): 400 `invalid_input`
 * - anything else: 500 `internal_error`, logged. The message is the real error in dev mode, `Internal error` otherwise.
 *
 * A constraint's error (`23…`) has its name in `constraint`, when PostgreSQL gives one (not for not null). Never the
 * DETAIL: it may hold the whole row.
 */
export function createErrorHandler(devMode: boolean): (e: unknown, c: Context) => Response {
  return (e, c) => {
    const { status, body } = errorJson(e, devMode);
    return c.json(body, status);
  };
}

/**
 * The status and body of an error, as {@link createErrorHandler} answers it: for the adapters' error handlers too. A
 * framework's own client errors (a body it can't parse, too large: their `status` or `statusCode` is 4xx) keep their
 * status.
 */
export function errorJson(error: unknown, devMode: boolean): { status: number; body: ErrorBody } {
  const e = error instanceof Error ? error : new Error(String(error));
  const json = (status: number, code: string, message: string) => ({ status, body: { error: code, message } });
  if (e instanceof ApiError) {
    return json(e.status, e.code, e.message);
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
  if (state?.startsWith('22')) {
    return json(400, 'invalid_input', e.message);
  }
  const status = clientStatus(e);
  if (status !== null) {
    const code = CLIENT_CODES[status] ?? 'http_error';
    return json(status, code, e.message || (status === 413 ? 'The request body is too large' : 'Bad request'));
  }
  console.error('Unobase: request failed', e);
  // Dev mode shows the cause to help debugging; otherwise internals are never sent to the client.
  return json(500, 'internal_error', devMode ? e.message || String(e) : 'Internal error');
}

/** The codes of the frameworks' own client errors, by status. */
const CLIENT_CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  413: 'payload_too_large',
};

/** The 4xx status of a framework's error (`status` or `statusCode`), or null. */
function clientStatus(e: Error): number | null {
  const { status, statusCode } = e as { status?: unknown; statusCode?: unknown };
  const value = typeof status === 'number' ? status : statusCode;
  return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value < 500 ? value : null;
}

/** The SQLSTATE of an error raised by PostgreSQL (postgres.js PostgresError), or null. */
function postgresState(e: Error): string | null {
  if (e.name !== 'PostgresError') {
    return null;
  }
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}
