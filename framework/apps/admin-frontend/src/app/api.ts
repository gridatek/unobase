import { inject, Injectable, InjectionToken, signal } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import { adminClient, twoFactorClient } from 'better-auth/client/plugins';

/**
 * The backend's URL, from `config.json` (read in main.ts, docs/deploy/README.md): the admin backend's, or a project
 * backend's with the admin feature. Empty: the same origin, where nginx or the dev server forwards /admin and /api/auth.
 */
export const BACKEND_URL = new InjectionToken<string>('BACKEND_URL', {
  factory: () => '',
});

/** The backend is in external mode (docs/auth/external-auth.md): the admin logs in at its login server. */
export const EXTERNAL_AUTH = new InjectionToken<boolean>('EXTERNAL_AUTH', {
  factory: () => false,
});

/** External mode: this frontend's client at the login server, from `config.json`. Empty: the backend's. */
export const AUTH_CLIENT_ID = new InjectionToken<string>('AUTH_CLIENT_ID', {
  factory: () => '',
});

/**
 * The Unobase client for this app, as in the project frontends. Cookie mode: the session is an HttpOnly cookie set by
 * the backend (a backend on another origin must be on the same site, e.g. api.example.com for admin.example.com).
 * External mode: the login server's access token, kept for the tab and refreshed by the client.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient = createClient({
    auth: inject(EXTERNAL_AUTH) ? 'external' : 'cookie',
    backendUrl: inject(BACKEND_URL),
    clientId: inject(AUTH_CLIENT_ID) || undefined,
    // External mode: back to the admin, /admin/, not its origin's / (another page, or a redirect that drops the code).
    // The login server must know it: the admin's URL + /admin/ (docs/features/admin.md).
    redirectUri: `${location.origin}/admin/`,
  });
  /** The backend's own accounts (not external mode): Better Auth's client logs in, on the same session. */
  readonly auth = createAuthClient({ ...this.client.authOptions, plugins: [twoFactorClient(), adminClient()] });
  /**
   * Logged in with one of these accounts: Better Auth's admin endpoints answer. Not in external mode, nor in dev mode
   * without a login.
   */
  readonly manages = signal(false);
}

/** What Better Auth's client answers, or its error thrown. */
export async function answer<T>(
  call: Promise<{ data: T; error: { message?: string; statusText: string } | null }>,
): Promise<NonNullable<T>> {
  const { data, error } = await call;
  if (error) throw new Error(error.message ?? error.statusText);
  return data!;
}
