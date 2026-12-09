import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';

import type { AccountsFunctions } from './api-types';

export type { UnobaseConsent, UnobaseConsentRequest, UnobaseUser } from '@unobase/client';
// Generated from the database's functions: unobase api-types. Their rows (RETURNS TABLE) are typed inline.
export type { AccountsFunctions } from './api-types';
export type RegisteredApp = AccountsFunctions['admin_apps']['returns'][number];
export type UserAppRole = AccountsFunctions['admin_users']['returns'][number];

/** The backend's URL, from `config.json` (read in main.ts, docs/deploy/README.md): its own address, on the same site. */
export const BACKEND_URL = new InjectionToken<string>('BACKEND_URL', {
  factory: () => '',
});

/**
 * The Unobase client for the login server's own pages. Cookie mode: the login server's session is the cookie, which
 * its authorize endpoint reads when an app sends the user here (docs/auth/login-server.md).
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient<AccountsFunctions> = createClient<AccountsFunctions>({
    auth: 'cookie',
    baseUrl: inject(BACKEND_URL),
  });
}
