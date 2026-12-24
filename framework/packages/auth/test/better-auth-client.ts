/**
 * A browser with Better Auth's own client (`better-auth/client`), as a builder's page has it: it keeps the cookies and
 * sends its page's origin. The endpoints it calls are Better Auth's, on an Unobase backend.
 */
import { createAuthClient } from 'better-auth/client';
import { emailOTPClient, twoFactorClient } from 'better-auth/client/plugins';

export class Device {
  readonly cookies = new Map<string, string>();
  readonly base: string;
  readonly origin: string;
  readonly agent: string;
  readonly auth;

  constructor(base: string, origin: string, agent = 'test') {
    this.base = base;
    this.origin = origin;
    this.agent = agent;
    this.auth = createAuthClient({
      baseURL: base,
      basePath: '/auth',
      fetchOptions: { customFetchImpl: (url, init) => this.fetch(String(url), init) },
      plugins: [twoFactorClient(), emailOTPClient()],
    });
  }

  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('Origin', this.origin);
    headers.set('User-Agent', this.agent);
    if (this.cookies.size > 0) {
      headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    }
    const response = await fetch(new URL(url, this.base), { ...init, headers, redirect: 'manual' });
    for (const cookie of response.headers.getSetCookie()) {
      const [name, ...value] = cookie.split(';')[0]!.split('=');
      if (/max-age=0/i.test(cookie)) this.cookies.delete(name!);
      else this.cookies.set(name!, value.join('='));
    }
    return response;
  };

  /** An SQL function, or any other endpoint of the backend, with the same cookie. */
  post = (path: string, body: unknown = {}) =>
    this.fetch(path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
}
