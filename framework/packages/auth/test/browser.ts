/**
 * A browser for the tests: it keeps the backend's cookies and follows no redirect by itself. `base` is where the backend
 * listens; `address` (default the same) the public URL it is configured with (`backend.url`), e.g. https behind a proxy.
 */
import type { FakeOidcProvider, FakeUser } from './fake-oidc.ts';

export type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

export class Browser {
  readonly cookies = new Map<string, string>();
  readonly base: string;
  readonly address: string;

  constructor(base: string, address = base) {
    this.base = base;
    this.address = address;
  }

  async request(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<TestResponse> {
    const ours = url.startsWith('/') || url.startsWith(this.address);
    const target = url.startsWith('/') ? this.base + url : ours ? this.base + url.slice(this.address.length) : url;
    const all: Record<string, string> = { ...headers };
    if (ours && this.cookies.size > 0) {
      all['Cookie'] = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    if (body !== undefined) all['Content-Type'] ??= 'application/json';
    const response = await fetch(target, {
      method,
      headers: all,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      redirect: 'manual',
    });
    if (ours) {
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const [name, ...value] = pair!.split('=');
        if (/max-age=0/i.test(cookie)) this.cookies.delete(name!);
        else this.cookies.set(name!, value.join('='));
      }
    }
    return response as TestResponse;
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body: unknown = {}, headers?: Record<string, string>) => this.request('POST', path, body, headers);
  patch = (path: string, body: unknown) => this.request('PATCH', path, body);
  delete = (path: string, body?: unknown) => this.request('DELETE', path, body);

  /** A login with the test provider, by a link as the client does it. Answers where the backend sends the browser back. */
  async loginWith(provider: FakeOidcProvider, user: FakeUser, query = 'redirect=/'): Promise<string> {
    provider.next(user);
    const started = await this.get(`/auth/providers/oidc/login?${query}`);
    if (started.status !== 302) throw new Error(`login: ${started.status} ${await started.text()}`);
    const authorized = await this.request('GET', started.headers.get('location')!);
    const callback = await this.request('GET', authorized.headers.get('location')!);
    if (callback.status !== 302) throw new Error(`callback: ${callback.status} ${await callback.text()}`);
    return callback.headers.get('location')!;
  }
}
