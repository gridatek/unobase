import type { UnobaseConfig } from '../config.ts';
import type { Context } from './context.ts';

/** A cookie of the request, decoded, or undefined. */
export function getCookie(c: Context, name: string): string | undefined {
  return parseCookies(c.req.header('Cookie'))[name];
}

/** The cookies of a `Cookie` header, decoded; the first of a repeated name. */
function parseCookies(header: string | undefined | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const pair of (header ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at < 0) continue;
    const name = pair.slice(0, at).trim();
    if (!name || name in cookies) continue;
    let value = pair.slice(at + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    try {
      cookies[name] = value.includes('%') ? decodeURIComponent(value) : value;
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

/** The session's cookie again, for as long as a session lasts from now: each time the session is extended. */
export function setSessionCookie(c: Context, auth: UnobaseConfig['auth'], token: string): void {
  const maxAge = auth.sessionDays * 24 * 60 * 60;
  const expires = new Date(Date.now() + maxAge * 1000).toUTCString();
  const secure = auth.cookieSecure ? '; Secure' : '';
  c.header(
    'Set-Cookie',
    `${auth.cookieName}=${encodeURIComponent(token)}; Max-Age=${maxAge}; Path=/; Expires=${expires}; HttpOnly${secure}; SameSite=Lax`,
    { append: true },
  );
}
