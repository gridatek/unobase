import { ApiError, type UnobaseConfig } from '@unobase/core';
import type { Router } from '@unobase/core/internal';

import { providerList } from './providers.ts';
import type { AuthService } from './service.ts';

/** The login server's discovery document (docs/auth/login-server.md): its issuer is the backend's URL + `/api/auth`. */
export const OPENID_CONFIGURATION = '/api/auth/.well-known/openid-configuration';

/** What Better Auth has no endpoint for. Everything else under `/api/auth` is its own (feature.ts). */
export function authRoutes(app: Router, auth: AuthService, unobase: UnobaseConfig): void {
  const config = unobase.auth;

  // The ways to log in, for the login page (docs/auth/social-login.md, docs/auth/passwordless.md).
  app.get('/api/auth/config', (c) =>
    c.json({
      mode: 'default' as const,
      password: config.passwordLogin,
      emailLogin: config.emailLogin,
      passkeys: config.passkeys !== null,
      twoFactor: config.twoFactor !== null,
      providers: providerList(config.providers),
    }),
  );

  // A provider login without cookies (docs/auth/social-login.md: a mobile app, another client), started in the browser that
  // opens it: the state cookie Better Auth binds the login to is set here, then the provider's page. It comes back to
  // {@link withLoginCode}. With cookies: Better Auth's signIn.social.
  app.get('/api/auth/providers/:provider/login', async (c) => {
    const provider = c.req.param('provider');
    if (!providerList(config.providers).some((p) => p.id === provider)) {
      throw new ApiError(404, 'not_found', `No login provider ${provider}`);
    }
    const state = c.req.query('state');
    if (!state) throw ApiError.badRequest('invalid_input', 'Add state, a random value of the app: it comes back with the code');
    const callbackURL = `${codeLogin(unobase)}?${new URLSearchParams({ redirect: frontendPath(c.req.query('redirect')), state })}`;
    const errorCallbackURL = `${unobase.appUrl}/login`;
    const started = await auth.betterAuth.api.signInSocial({
      body: { provider, callbackURL, errorCallbackURL, disableRedirect: true },
      headers: c.req.raw.headers,
      asResponse: true,
    });
    // An OpenID Connect provider that hasn't answered since the backend started.
    if (!started.ok) return c.redirect(`${errorCallbackURL}?error=oauth_provider_not_found`, 302);
    const { url } = (await started.json()) as { url: string };
    const response = new Response(null, { status: 302, headers: { Location: url } });
    for (const cookie of started.headers.getSetCookie()) response.headers.append('Set-Cookie', cookie);
    return response;
  });

  if (config.loginServer) {
    // The discovery document is Better Auth's, which it doesn't serve itself.
    app.get(OPENID_CONFIGURATION, async (c) => c.json(await auth.betterAuth.api.getOpenIdConfig()));
  }
}

/** Where Better Auth sends a login without cookies: no page, {@link withLoginCode} answers in its place. */
const codeLogin = (config: UnobaseConfig): string => `${config.backendUrl}/api/auth/providers/finish`;

/**
 * A provider login without cookies ends: the session it opened leaves as a one-time code, for the app that asked (its
 * `state`), and its cookie isn't set: the browser keeps its own session, if any. No code after the link of a verification
 * email, which goes back to the same page.
 */
export async function withLoginCode(response: Response, auth: AuthService, config: UnobaseConfig): Promise<Response> {
  const location = response.headers.get('Location');
  if (!location?.startsWith(`${codeLogin(config)}?`)) return response;
  const asked = new URL(location).searchParams;
  const target = new URL(`${config.appUrl}${frontendPath(asked.get('redirect') ?? undefined)}`);
  const headers = new Headers(response.headers);
  headers.delete('Set-Cookie');
  for (const cookie of response.headers.getSetCookie()) {
    const [name, value] = cookie.split(/[=;]/, 2) as [string, string];
    if (name !== config.auth.cookieName) {
      headers.append('Set-Cookie', cookie);
      continue;
    }
    const code = await auth.oneTimeCode(decodeURIComponent(value));
    if (!code) continue;
    target.searchParams.set('login_code', code);
    target.searchParams.set('state', asked.get('state') ?? '');
  }
  headers.set('Location', target.href);
  return new Response(null, { status: 302, headers });
}

/** Where to go back on the frontend: a path (`/projects`), else `/`. Never another site (no open redirect). */
export function frontendPath(redirect: string | undefined): string {
  return redirect && /^\/(?![/\\])/.test(redirect) ? redirect : '/';
}
