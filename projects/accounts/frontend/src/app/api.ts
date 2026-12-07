import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';

import type { AccountsFunctions } from './api-types';

export type { Consent, ConsentRequest, User } from '@unobase/client';
// Generated from the database's functions: unobase api-types.
export type { AccountsFunctions, App as RegisteredApp, UserAppRole } from './api-types';

/** The backend's URL, from `config.json` (read in main.ts, docs/deployment.md): its own address, on the same site. */
export const BACKEND_URL = new InjectionToken<string>('BACKEND_URL', {
  factory: () => '',
});

/**
 * The Unobase client for the login server's own pages. Cookie mode: the login server's session is the cookie, which
 * its authorize endpoint reads when an app sends the user here (docs/login-server.md).
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient<AccountsFunctions> = createClient<AccountsFunctions>({
    auth: 'cookie',
    baseUrl: inject(BACKEND_URL),
  });
}
