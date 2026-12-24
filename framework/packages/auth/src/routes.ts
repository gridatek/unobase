import { ApiError, type UnobaseConfig } from '@unobase/core';
import { deleteSessionCookie, readToken, type Router } from '@unobase/core/internal';

import { providerList } from './better-auth.ts';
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
  // opens it: the state cookie Better Auth binds the login to is set here, then the provider's page, then /finish. With
  // cookies: Better Auth's signIn.social.
  app.get('/api/auth/providers/:provider/login', async (c) => {
    const provider = c.req.param('provider');
    if (!providerList(config.providers).some((p) => p.id === provider)) {
      throw new ApiError(404, 'not_found', `No login provider ${provider}`);
    }
    const path = frontendPath(c.req.query('redirect'));
    const callbackURL = `${unobase.backendUrl}/api/auth/providers/finish?redirect=${encodeURIComponent(path)}`;
    const started = await auth.betterAuth.api.signInSocial({
      body: { provider, callbackURL, errorCallbackURL: `${unobase.appUrl}/login`, disableRedirect: true },
      headers: c.req.raw.headers,
      asResponse: true,
    });
    const { url } = (await started.json()) as { url: string };
    const response = new Response(null, { status: 302, headers: { Location: url } });
    for (const cookie of started.headers.getSetCookie()) response.headers.append('Set-Cookie', cookie);
    return response;
  });

  // It comes back here (its callbackURL); the session it opened, from the cookie, becomes a one-time code for the
  // frontend, which exchanges it at /api/auth/one-time-token/verify.
  app.get('/api/auth/providers/finish', async (c) => {
    const code = await auth.oneTimeCode(readToken(c, config.cookieName));
    if (code === null) {
      return c.redirect(`${unobase.appUrl}/login?error=no_session`, 302);
    }
    // The session goes to the client with the code: none stays in this browser.
    deleteSessionCookie(c, config);
    const target = new URL(`${unobase.appUrl}${frontendPath(c.req.query('redirect'))}`);
    target.searchParams.set('login_code', code);
    return c.redirect(target.toString(), 302);
  });

  if (config.loginServer) {
    // The discovery document is Better Auth's, which it doesn't serve itself.
    app.get(OPENID_CONFIGURATION, async (c) => c.json(await auth.betterAuth.api.getOpenIdConfig()));
  }
}

/** Where to go back on the frontend: a path (`/projects`), else `/`. Never another site (no open redirect). */
export function frontendPath(redirect: string | undefined): string {
  return redirect && /^\/(?![/\\])/.test(redirect) ? redirect : '/';
}
