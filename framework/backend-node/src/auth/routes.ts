import type { Context, Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';

import type { UnobaseConfig } from '../config.ts';
import { type UnobaseEnv, requireUser } from '../context.ts';
import { ApiError } from '../errors.ts';
import type { AuthService, Session } from './service.ts';
import { readToken } from './tokens.ts';

/**
 * `/auth/*` (AuthController.java): signup, login, logout, the current user, email verification and password reset.
 *
 * Signup and login set an HttpOnly, SameSite=Strict session cookie (web apps) and also return the token in the body,
 * for clients that send `Authorization: Bearer <token>` (mobile and others).
 */
export function authRoutes(app: Hono<UnobaseEnv>, auth: AuthService, config: UnobaseConfig['auth']): void {
  const withCookie = (c: Context, session: Session, status: 200 | 201) => {
    if (session.token === null) {
      // UB_AUTH_REQUIRE_VERIFIED_EMAIL: the account exists, the session comes after the email is confirmed.
      return c.json({ user: session.user }, status);
    }
    const maxAge = config.sessionDays * 24 * 60 * 60;
    setCookie(c, config.cookieName, session.token, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Strict',
      path: '/',
      maxAge,
      expires: new Date(Date.now() + maxAge * 1000),
    });
    return c.json({ user: session.user, token: session.token }, status);
  };

  app.post('/auth/signup', async (c) => {
    const { email, password } = await body(c, 'email and password');
    return withCookie(c, await auth.signup(email, password), 201);
  });

  app.post('/auth/login', async (c) => {
    const { email, password } = await body(c, 'email and password');
    return withCookie(c, await auth.login(email, password), 200);
  });

  app.post('/auth/logout', async (c) => {
    await auth.logout(readToken(c, config.cookieName));
    deleteCookie(c, config.cookieName, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Strict',
      path: '/',
    });
    return c.body(null, 204);
  });

  app.get('/auth/me', (c) => c.json(requireUser(c)));

  app.post('/auth/verify-email', async (c) => {
    const { token } = await body(c, 'token');
    return c.json(await auth.verifyEmail(token));
  });

  app.post('/auth/resend-verification', async (c) => {
    await auth.resendVerification(requireUser(c));
    return c.body(null, 204);
  });

  app.post('/auth/forgot-password', async (c) => {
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

async function body(c: Context, fields: string): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    value = undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw ApiError.badRequest('invalid_body', `The request body must be a JSON object with ${fields}`);
  }
  return value as Record<string, unknown>;
}
