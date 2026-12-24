import type { Context } from '@unobase/core/internal';

/**
 * Whether a request comes from the app's own pages, or from no page at all. A browser names the page's origin in `Origin`,
 * on every request but plain reads; other clients (mobile, servers) send none.
 */
export function fromAllowedOrigin(c: Context, allowed: ReadonlySet<string>): boolean {
  const origin = c.req.header('Origin');
  if (origin === undefined || allowed.has(origin)) return true;
  // The backend's own origin under another name (a dev server's port, an address on the local network).
  if (c.req.header('Sec-Fetch-Site') === 'same-origin') return true;
  try {
    return new URL(origin).host === c.req.header('Host');
  } catch {
    return false; // "null": a page without an origin
  }
}
