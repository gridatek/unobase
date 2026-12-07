import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

/** An error returned to the client as `{"error": code, "message": message}`. */
export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;

  constructor(status: ContentfulStatusCode, code: string, message: string) {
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

/** The error body for a status and code. */
export function errorBody(c: Context, status: ContentfulStatusCode, code: string, message: string): Response {
  return c.json({ error: code, message }, status);
}

/**
 * Turns errors into JSON responses. PostgreSQL errors are mapped by SQLSTATE so that
 * SQL functions can signal client errors:
 *
 * - `42501` (insufficient privilege, raised by RLS or a function): 403 `forbidden`
 * - `P0001` (`RAISE EXCEPTION`): 400 `function_error`
 * - `22…` (bad data) and `23…` (constraint violation): 400 `invalid_input`
 * - anything else: 500 `internal_error`, logged. The message is the real error in dev mode, `Internal error` otherwise.
 */
export function createErrorHandler(devMode: boolean): (e: Error, c: Context) => Response {
  return (e, c) => handleError(e, c, devMode);
}

function handleError(e: Error, c: Context, devMode: boolean): Response {
  if (e instanceof ApiError) {
    return errorBody(c, e.status, e.code, e.message);
  }
  if (e instanceof HTTPException) {
    const status = e.status as ContentfulStatusCode;
    const code = status === 413 ? 'payload_too_large' : status === 400 ? 'bad_request' : 'http_error';
    return errorBody(c, status, code, e.message || (status === 413 ? 'The request body is too large' : 'Bad request'));
  }
  const state = postgresState(e);
  if (state === '42501') {
    return errorBody(c, 403, 'forbidden', e.message || 'Forbidden');
  }
  if (state === 'P0001') {
    return errorBody(c, 400, 'function_error', e.message);
  }
  if (state !== null && (state.startsWith('22') || state.startsWith('23'))) {
    return errorBody(c, 400, 'invalid_input', e.message);
  }
  console.error('Unobase: request failed', e);
  // Dev mode shows the cause to help debugging; otherwise internals are never sent to the client.
  return errorBody(c, 500, 'internal_error', devMode ? e.message || String(e) : 'Internal error');
}

/** The SQLSTATE of an error raised by PostgreSQL (postgres.js PostgresError), or null. */
function postgresState(e: Error): string | null {
  if (e.name !== 'PostgresError') {
    return null;
  }
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}
