import { Injectable } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';

import type { DemoEndpoints, DemoFunctions } from './api-types';

export type { StoredFile, User } from '@unobase/client';
// Generated from the database's functions and the project spec (api/openapi.yaml): nx run demo:api-types.
export type {
  DemoEndpoints,
  DemoFunctions,
  Project,
  ProjectStats,
  ProjectSummary,
} from './api-types';

/**
 * The Unobase client for this app, on the same origin (nginx or the dev server proxies to the backend).
 * Cookie mode: the session is an HttpOnly cookie set by the backend, so no token is handled here.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient<DemoFunctions, DemoEndpoints> = createClient<
    DemoFunctions,
    DemoEndpoints
  >({ auth: 'cookie' });
}
