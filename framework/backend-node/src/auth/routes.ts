import type { Context, Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';

import type { MonobaseConfig } from '../config.ts';
import { type MonobaseEnv, requireUser } from '../context.ts';
import { ApiError } from '../errors.ts';
import type { AuthService, Session } from './service.ts';
import { readToken } from './tokens.ts';

/**
 * `/auth/signup`, `/auth/login`, `/auth/logout`, `/auth/me` (AuthController.java).
 *
 * Signup and login set an HttpOnly, SameSite=Strict session cookie (web apps) and also return the token in the body,
 * for clients that send `Authorization: Bearer <token>` (mobile and others).
 */
export function authRoutes(app: Hono<MonobaseEnv>, auth: AuthService, config: MonobaseConfig['auth']): void {
  const withCookie = (c: Context, session: Session, status: 200 | 201) => {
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
    const { email, password } = await credentials(c);
    return withCookie(c, await auth.signup(email, password), 201);
  });

  app.post('/auth/login', async (c) => {
    const { email, password } = await credentials(c);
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
}

async function credentials(c: Context): Promise<{ email: unknown; password: unknown }> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw ApiError.badRequest('invalid_body', 'The request body must be a JSON object with email and password');
  }
  const { email, password } = body as Record<string, unknown>;
  return { email, password };
}
