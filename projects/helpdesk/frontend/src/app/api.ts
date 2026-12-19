import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';

import { type HelpdeskFunctions, values } from './types';

export type { User } from '@unobase/client';
// The project's types, from its database: unobase types (docs/database/types.md).
export type { HelpdeskFunctions, MessageTypeRow, TicketTypeRow } from './types';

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
    backendUrl: inject(BACKEND_URL),
    // Dates as Temporal values, as the types say (docs/database/types.md).
    values,
  });
}
