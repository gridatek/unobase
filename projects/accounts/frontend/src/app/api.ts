import { inject, Injectable, InjectionToken } from '@angular/core';
import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { createClient, UnobaseClient } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';

import { type AccountsFunctions, values } from './types';

export type { User } from '@unobase/client';
// The project's types, from its database: unobase types (docs/database/types.md). Their rows (RETURNS TABLE) are typed inline.
export type { AccountsFunctions } from './types';
export type RegisteredApp = AccountsFunctions['admin_apps']['returns'][number];
export type UserAppRole = AccountsFunctions['admin_users']['returns'][number];

/** The backend's URL, from `config.json` (read in main.ts, docs/deploy/README.md): its own address, on the same site. */
export const BACKEND_URL = new InjectionToken<string>('BACKEND_URL', {
  factory: () => '',
});

/** Better Auth's client answers `{ data, error }`: the data, or the error thrown. */
export async function answer<A extends { data: unknown; error: { message?: string; statusText: string } | null }>(
  call: Promise<A>,
): Promise<Extract<A, { error: null }>['data']> {
  const { data, error } = await call;
  if (error) throw new Error(error.message ?? error.statusText);
  return data;
}

/**
 * The clients for the login server's own pages: Better Auth's for the accounts, Unobase's for the rest. Cookie mode: the login server's session is the cookie, which
 * its authorize endpoint reads when an app sends the user here (docs/auth/login-server.md).
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient<AccountsFunctions> = createClient<AccountsFunctions>({
    auth: 'cookie',
    backendUrl: inject(BACKEND_URL),
    // Dates as Temporal values, as the types say (docs/database/types.md).
    values,
  });
  /**
   * oauthProviderClient: on a page opened by an app, the app's request goes with the login (or the consent), and the
   * browser then goes back to the app.
   */
  readonly auth = createAuthClient({ ...this.client.authOptions, plugins: [oauthProviderClient()] });
}
