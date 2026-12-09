import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';

import type { HelpdeskFunctions } from './api-types';

export type { UnobaseUser } from '@unobase/client';
// Generated from the database's functions: unobase api-types.
export type { HelpdeskFunctions, MessageRow, TicketRow } from './api-types';

/** The backend's URL, from `config.json` (read in main.ts, docs/deploy/README.md). */
export const BACKEND_URL = new InjectionToken<string>('BACKEND_URL', {
  factory: () => '',
});

/**
 * The Unobase client for the helpdesk. External mode (docs/auth/external-auth.md): users log in on the company's login server
 * (projects/accounts); the client keeps its access token for the tab and refreshes it.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient<HelpdeskFunctions> = createClient<HelpdeskFunctions>({
    auth: 'external',
    baseUrl: inject(BACKEND_URL),
  });
}
