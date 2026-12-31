/**
 * A browser for the tests: it keeps the backend's cookies and follows no redirect by itself. `base` is where the backend
 * listens; `address` (default the same) the public URL it is configured with (`url`), e.g. https behind a proxy;
 * `page` (default the same) the frontend's address: a browser says where a POST comes from (Origin).
 */
import type { FakeOidcProvider, FakeUser } from './fake-oidc.ts';

export type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

export class Browser {
  readonly cookies = new Map<string, string>();
  readonly base: string;
  readonly address: string;
  readonly page: string;

  constructor(base: string, address = base, page = address) {
    this.base = base;
    this.address = address;
    this.page = page;
  }

  async request(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<TestResponse> {
    const ours = url.startsWith('/') || url.startsWith(this.address);
    const target = url.startsWith('/') ? this.base + url : ours ? this.base + url.slice(this.address.length) : url;
    const all: Record<string, string> = { ...(method === 'GET' ? {} : { Origin: this.page }), ...headers };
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

  /** The user of the session, or null. */
  async user(): Promise<{ id: string; email: string; name: string; emailVerified: boolean; roles: string[] } | null> {
    return (await (await this.get('/api/auth/get-session')).json())?.user ?? null;
  }

  async signUp(email: string, password: string): Promise<{ id: string; token: string }> {
    const answer = await this.post('/api/auth/sign-up/email', { email, password, name: '' });
    if (answer.status !== 200) throw new Error(`signup: ${answer.status} ${await answer.text()}`);
    return { id: (await answer.json()).user.id, token: answer.headers.get('set-auth-token')! };
  }

  /**
   * A login with the test provider, as a page starts it (Better Auth's signIn.social), of the app of this name. Answers
   * where it comes back. No page for its errors, as an app may forget: the app's login page.
   */
  async loginWith(provider: FakeOidcProvider, user: FakeUser | null, page = '/', app?: string): Promise<string> {
    const started = await this.post(
      '/api/auth/sign-in/social',
      { provider: 'oidc', callbackURL: page },
      app === undefined ? {} : { 'Unobase-App': app },
    );
    if (started.status !== 200) throw new Error(`login: ${started.status} ${await started.text()}`);
    return this.throughProvider(provider, user, (await started.json()).url);
  }

  /** The same without cookies: the link a mobile app opens, with its `state`. Answers where it comes back. */
  async openLogin(provider: FakeOidcProvider, user: FakeUser, page = '/', state = 'app-state'): Promise<string> {
    const started = await this.get(`/api/auth/providers/oidc/login?${new URLSearchParams({ redirect: page, state })}`);
    if (started.status !== 302) throw new Error(`login: ${started.status} ${await started.text()}`);
    return this.throughProvider(provider, user, started.headers.get('location')!);
  }

  /** From the provider's page, whoever sent the browser there, to where the backend sends it back. */
  async throughProvider(provider: FakeOidcProvider, user: FakeUser | null, url: string): Promise<string> {
    provider.next(user);
    const authorized = await this.request('GET', url);
    const callback = await this.request('GET', authorized.headers.get('location')!);
    if (callback.status !== 302) throw new Error(`callback: ${callback.status} ${await callback.text()}`);
    return callback.headers.get('location')!;
  }
}
