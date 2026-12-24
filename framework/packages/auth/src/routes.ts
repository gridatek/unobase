import { ApiError, type UnobaseConfig } from '@unobase/core';
import {
  type Context,
  deleteSessionCookie,
  getCookie,
  type Handler,
  plainToken,
  readToken,
  requireUser,
  type Router,
  setSessionCookie,
} from '@unobase/core/internal';
import { APIError } from 'better-auth/api';

import { clientAddress } from './address.ts';
import { CLIENT_ADDRESS_HEADER, providerList } from './better-auth.ts';
import type { AuthService, LoginResult } from './service.ts';

/**
 * `/auth/*`: signup, login, logout, the current user, email verification and password reset.
 *
 * Signup and login set an HttpOnly, SameSite=Lax session cookie (web apps) and also return the token in the body,
 * for clients that send `Authorization: Bearer <token>` (mobile and others).
 */
export function authRoutes(router: Router, auth: AuthService, unobase: UnobaseConfig): void {
  // A refusal of one of the project's plugins (a banned user, a leaked password) is an answer of ours, not a 500.
  const refusing =
    (handler: Handler): Handler =>
    async (c, next) => {
      try {
        return await handler(c, next);
      } catch (e) {
        throw e instanceof APIError ? refusal(e.statusCode, e.body, e) : e;
      }
    };
  const app = {
    get: (path: string, handler: Handler) => router.get(path, refusing(handler)),
    post: (path: string, handler: Handler) => router.post(path, refusing(handler)),
    patch: (path: string, handler: Handler) => router.patch(path, refusing(handler)),
    delete: (path: string, handler: Handler) => router.delete(path, refusing(handler)),
  };
  const config = unobase.auth;
  /** The logged-in user's session token, as `ub.sessions` has it. */
  const token = (c: Context) => plainToken(readToken(c, config.cookieName)!);
  /**
   * The limits per address on the backend's own routes (docs/auth/login-server.md, "Limits per address"): login attempts,
   * and accounts made and emails asked; each route its own count. Off: nothing counted.
   */
  const limit = async (c: Context, kind: 'login' | 'signup') => {
    if (!config.rateLimit.enabled) return;
    await auth.countRequest(clientAddress(c, unobase.clientAddressHeader), c.req.path, config.rateLimit[kind]);
  };
  /** The browser or app that logs in, and its address: the session keeps them, for the user's list (docs/auth/account.md). */
  const device = (c: Context) => {
    const headers = new Headers();
    const agent = c.req.header('User-Agent');
    const address = clientAddress(c, unobase.clientAddressHeader);
    if (agent) headers.set('User-Agent', agent);
    if (address) headers.set(CLIENT_ADDRESS_HEADER, address);
    return headers;
  };
  const withCookie = (c: Context, session: LoginResult, status: 200 | 201) => {
    if ('ticket' in session) {
      // Two-factor (docs/auth/two-factor.md): no session before the code.
      return c.json(session, status);
    }
    if (session.token === null) {
      // 'auth.require-verified-email': the account exists, the session comes after the email is confirmed.
      return c.json({ user: session.user }, status);
    }
    setSessionCookie(c, config, session.token);
    return c.json({ user: session.user, token: session.token }, status);
  };

  // The ways to log in, for the login page (docs/auth/social-login.md, docs/auth/passwordless.md).
  app.get('/auth/providers', (c) =>
    c.json({
      password: config.passwordLogin,
      emailLogin: config.emailLogin,
      passkeys: config.passkeys !== null,
      twoFactor: config.twoFactor !== null,
      providers: providerList(config.providers),
    }),
  );

  // Email login (docs/auth/passwordless.md): a code by email, then the code for a session. Off: 404.
  if (config.emailLogin) {
    app.post('/auth/email-login', async (c) => {
      await limit(c, 'signup');
      const { email } = await body(c, 'email');
      await auth.emailLogin(email);
      return c.body(null, 204);
    });

    app.post('/auth/email-login/verify', async (c) => {
      await limit(c, 'login');
      const { email, code } = await body(c, 'email and code');
      return withCookie(c, await auth.verifyEmailLogin(email, code, device(c)), 200);
    });
  }

  // Passkeys (docs/auth/passwordless.md): adding one (logged in), logging in with one, listing, renaming, removing. Each
  // ceremony is two calls: the options for the browser with a flow, then the device's answer with the flow. Off: 404.
  if (config.passkeys) {
    app.post('/auth/passkeys/register/options', async (c) =>
      c.json(await auth.passkeyRegisterOptions(requireUser(c), token(c))),
    );

    app.post('/auth/passkeys/register', async (c) => {
      const input = await body(c, 'response and flow');
      return c.json(await auth.addPasskey(requireUser(c), token(c), input), 201);
    });

    app.post('/auth/passkeys/login/options', async (c) => c.json(await auth.passkeyLoginOptions()));

    app.post('/auth/passkeys/login', async (c) => {
      await limit(c, 'login');
      const input = await body(c, 'response and flow');
      return withCookie(c, await auth.passkeyLogin(input, device(c)), 200);
    });

    app.get('/auth/passkeys', async (c) => c.json(await auth.passkeys(requireUser(c))));

    app.patch('/auth/passkeys/:id', async (c) => {
      const { name } = await body(c, 'name');
      return c.json(await auth.renamePasskey(requireUser(c), c.req.param('id'), name));
    });

    app.delete('/auth/passkeys/:id', async (c) => {
      await auth.removePasskey(requireUser(c), c.req.param('id'));
      return c.body(null, 204);
    });
  }

  // Two-factor (docs/auth/two-factor.md): setting it up, the second step of a login (or of a session that needs it),
  // turning it off, new recovery codes. Off: 404.
  if (config.twoFactor) {
    app.post('/auth/two-factor/setup', async (c) => {
      await limit(c, 'login');
      const { password } = await body(c, 'password (when the account has one)');
      return c.json(await auth.twoFactorSetup(requireUser(c), token(c), password));
    });

    app.post('/auth/two-factor/enable', async (c) => {
      const { code } = await body(c, 'code');
      return c.json(await auth.twoFactorEnable(requireUser(c), token(c), code, device(c)));
    });

    app.post('/auth/two-factor/verify', async (c) => {
      await limit(c, 'login');
      const input = await body(c, 'ticket and code or recoveryCode');
      const user = c.get('user');
      // A login by a plugin (a username's) has its ticket in Better Auth's cookie.
      const waiting = !user && input.ticket === undefined && getCookie(c, await auth.twoFactorCookie());
      if (waiting) input.ticket = encodeURIComponent(waiting);
      return withCookie(c, await auth.twoFactorVerify(input, user && { user, token: token(c) }, device(c)), 200);
    });

    app.post('/auth/two-factor/disable', async (c) => {
      await limit(c, 'login');
      await auth.twoFactorDisable(requireUser(c), token(c), await body(c, 'code or recoveryCode'), device(c));
      return c.body(null, 204);
    });

    app.post('/auth/two-factor/recovery-codes', async (c) => {
      await limit(c, 'login');
      return c.json(await auth.newRecoveryCodes(requireUser(c), token(c), await body(c, 'code')));
    });
  }

  // Starts a provider login in the browser that opens it (docs/auth/social-login.md): the state cookie Better Auth binds the
  // login to is set here, then the provider's page. `mode=token` (mobile, other clients): back through /finish.
  app.get('/auth/providers/:provider/login', async (c) => {
    const provider = c.req.param('provider');
    if (!providerList(config.providers).some((p) => p.id === provider)) {
      throw new ApiError(404, 'not_found', `No login provider ${provider}`);
    }
    const path = frontendPath(c.req.query('redirect'));
    const callbackURL =
      c.req.query('mode') === 'token'
        ? `${unobase.backendUrl}/auth/providers/finish?redirect=${encodeURIComponent(path)}`
        : `${unobase.appUrl}${path}`;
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

  // Token mode (docs/auth/social-login.md): a provider login comes back here (its callbackURL); the session it opened, from
  // the cookie, becomes a one-time code for the frontend, which exchanges it at /auth/one-time-token/verify.
  app.get('/auth/providers/finish', async (c) => {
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

  // Email links: also for users a provider created without a verified email.
  app.post('/auth/verify-email', async (c) => {
    const { token } = await body(c, 'token');
    return c.json(await auth.verifyEmail(token));
  });

  app.post('/auth/resend-verification', async (c) => {
    const user = requireUser(c);
    await limit(c, 'signup');
    await auth.resendVerification(user);
    return c.body(null, 204);
  });

  app.post('/auth/logout', async (c) => {
    await auth.logout(readToken(c, config.cookieName));
    deleteSessionCookie(c, config);
    return c.body(null, 204);
  });

  app.get('/auth/me', (c) => c.json(requireUser(c)));

  // The user's own account (docs/auth/account.md).
  app.patch('/auth/me', async (c) =>
    c.json(await auth.updateUser(requireUser(c), token(c), await body(c, 'name, image or both'))),
  );

  app.post('/auth/change-email', async (c) => {
    const user = requireUser(c);
    await limit(c, 'signup');
    await auth.changeEmail(user, token(c), await body(c, 'email, and password when the account has one'));
    return c.body(null, 204);
  });

  app.get('/auth/sessions', async (c) => c.json(await auth.sessions(requireUser(c), token(c))));

  app.delete('/auth/sessions', async (c) => {
    await auth.endOtherSessions(requireUser(c), token(c));
    return c.body(null, 204);
  });

  app.delete('/auth/sessions/:id', async (c) => {
    await auth.endSession(requireUser(c), token(c), c.req.param('id'));
    return c.body(null, 204);
  });

  app.post('/auth/delete-account', async (c) => {
    const user = requireUser(c);
    await limit(c, 'login');
    await auth.deleteAccount(user, token(c), await body(c, 'password when the account has one, code with two-factor on'));
    deleteSessionCookie(c, config);
    return c.body(null, 204);
  });

  // auth.password-login=false: no email and password; these answer 404.
  if (!config.passwordLogin) {
    return;
  }

  app.post('/auth/signup', async (c) => {
    await limit(c, 'signup');
    const { email, password, name } = await body(c, 'email and password');
    return withCookie(c, await auth.signup(email, password, name, device(c)), 201);
  });

  app.post('/auth/change-password', async (c) => {
    const user = requireUser(c);
    await limit(c, 'login');
    await auth.changePassword(user, token(c), await body(c, 'newPassword, and password when the account has one'));
    return c.body(null, 204);
  });

  app.post('/auth/login', async (c) => {
    await limit(c, 'login');
    const { email, password } = await body(c, 'email and password');
    return withCookie(c, await auth.login(email, password, device(c)), 200);
  });

  app.post('/auth/forgot-password', async (c) => {
    await limit(c, 'signup');
    const { email } = await body(c, 'email');
    await auth.forgotPassword(email);
    return c.body(null, 204);
  });

  app.post('/auth/reset-password', async (c) => {
    const { token, password } = await body(c, 'token and password');
    await auth.resetPassword(token, password);
    return c.body(null, 204);
  });
}

/** Better Auth's refusal, or its plugin's, as our error; what isn't one (a 5xx) as it was. */
export function refusal(status: number, body: unknown, error?: unknown): unknown {
  const { code, message } = (body ?? {}) as { code?: unknown; message?: unknown };
  if (status < 400 || status > 499) return error ?? new Error(`Better Auth answered ${status}`);
  return new ApiError(
    status,
    typeof code === 'string' ? code.toLowerCase() : 'refused',
    typeof message === 'string' ? message : 'Refused',
  );
}

/** Where to go back on the frontend: a path (`/projects`), else `/`. Never another site (no open redirect). */
export function frontendPath(redirect: string | undefined): string {
  return redirect && /^\/(?![/\\])/.test(redirect) ? redirect : '/';
}

async function body(c: Context, fields: string): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch (e) {
    if (e instanceof ApiError) throw e;
    value = undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw ApiError.badRequest('invalid_body', `The request body must be a JSON object with ${fields}`);
  }
  return value as Record<string, unknown>;
}
