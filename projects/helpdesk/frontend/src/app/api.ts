import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, type FrontendConfig } from '@unobase/client';

import type { Database, Tables } from './types';

export type { User } from '@unobase/client';
// The project's types, from its database: unobase types (docs/database/types.md).
export type Ticket = Tables<'ticket_details'>;
export type Message = Tables<'conversation'>;

/** `config.json` (read in main.ts, docs/deploy/README.md): this app's name, and where the backend is. */
export const CONFIG = new InjectionToken<Partial<FrontendConfig>>('CONFIG', {
  factory: () => ({}),
});

/**
 * The Unobase client for the helpdesk. External mode (docs/auth/external-auth.md): users log in on the company's login server
 * (projects/accounts); the client keeps its access token for the tab and refreshes it.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client = createClient<Database>({
    auth: 'external',
    ...inject(CONFIG),
  });
}
