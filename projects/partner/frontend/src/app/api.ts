import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';

import { type PartnerFunctions, values } from './types';

export type { User } from '@unobase/client';
// The project's types, from its database: unobase types (docs/database/types.md).
export type { PartnerFunctions, WishRow } from './types';

/** The backend's URL, from `config.json` (read in main.ts, docs/deploy/README.md). */
export const BACKEND_URL = new InjectionToken<string>('BACKEND_URL', {
  factory: () => '',
});

/**
 * The Unobase client for the partner. External mode (docs/auth/external-auth.md): users log in with their account at the
 * company (projects/accounts), once they allowed the partner there; the client keeps its access token for the tab and
 * refreshes it.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient<PartnerFunctions> = createClient<PartnerFunctions>({
    auth: 'external',
    backendUrl: inject(BACKEND_URL),
    // Dates as Temporal values, as the types say (docs/database/types.md).
    values,
  });
}
