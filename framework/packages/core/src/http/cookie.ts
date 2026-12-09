import type { UnobaseContext } from './context.ts';

export interface CookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  path?: string;
  domain?: string;
  /** Seconds. */
  maxAge?: number;
  expires?: Date;
}

/** A cookie of the request, decoded, or undefined. */
export function getCookie(c: UnobaseContext, name: string): string | undefined {
  return parseCookies(c.req.header('Cookie'))[name];
}

/** The cookies of a `Cookie` header, decoded; the first of a repeated name. */
export function parseCookies(header: string | undefined | null): Record<string, string> {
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

/** Sets a cookie on the response. */
export function setCookie(c: UnobaseContext, name: string, value: string, options: CookieOptions = {}): void {
  c.header('Set-Cookie', serializeCookie(name, value, options), { append: true });
}

/** Removes a cookie: the same name, path and domain, expired. */
export function deleteCookie(c: UnobaseContext, name: string, options: CookieOptions = {}): void {
  setCookie(c, name, '', { ...options, maxAge: 0, expires: new Date(0) });
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  let cookie = `${name}=${encodeURIComponent(value)}`;
  if (options.maxAge !== undefined) cookie += `; Max-Age=${Math.floor(options.maxAge)}`;
  if (options.domain) cookie += `; Domain=${options.domain}`;
  if (options.path) cookie += `; Path=${options.path}`;
  if (options.expires) cookie += `; Expires=${options.expires.toUTCString()}`;
  if (options.httpOnly) cookie += '; HttpOnly';
  if (options.secure) cookie += '; Secure';
  if (options.sameSite) cookie += `; SameSite=${options.sameSite}`;
  return cookie;
}
