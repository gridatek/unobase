/**
 * An error answered by the backend: `{"error": code, "message": ...}` with an HTTP status. `constraint`: the name of the
 * SQL constraint that refused a value (a unique one: the value is taken), if one did. Without an answer (no network, the
 * backend is down), `fetch`'s own error: a TypeError. `retryAfter`: after `too_many_requests`, in how many seconds to try again.
 * `requestId`: the request's number, when the backend's log says more of the error than its answer (a bug).
 */
export class UnobaseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly constraint?: string,
    readonly retryAfter?: number,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'UnobaseError';
  }
}

/** The backend's error, from its answer. Cancelled, or the connection lost, while it arrives: `fetch`'s own error. */
export async function toError(response: Response): Promise<UnobaseError> {
  const text = await response.text();
  let body: { error?: string; message?: string; constraint?: string; retryAfter?: number; requestId?: string } | null = null;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON
  }
  const message = body?.message || `Request failed (${response.status})`;
  return new UnobaseError(response.status, body?.error || 'http_error', message, body?.constraint, body?.retryAfter, body?.requestId);
}
