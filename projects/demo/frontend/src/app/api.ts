import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';

import { type DemoEndpoints, type DemoFunctions, values } from '../../../shared/types';

export type { LoginMethod, Passkey, StoredFile, User, UserSession } from '@unobase/client';
// The project's types, shared with the backend (shared/types.ts): unobase types, from the database and the backend's
// spec (backend/openapi.yaml).
export type {
  DemoEndpoints,
  DemoFunctions,
  ProfileTypeRow,
  ProjectRow,
  ProjectStats,
  ProjectSummary,
} from '../../../shared/types';

/**
 * The backend's URL, from `config.json` (read in main.ts, docs/deploy/README.md). Empty: the same origin, where nginx,
 * the dev server or the CDN forwards the API paths to the backend.
 */
export const BACKEND_URL = new InjectionToken<string>('BACKEND_URL', {
  factory: () => '',
});

/**
 * Where public files (profile pictures) are read from, from `config.json`: the public bucket or a CDN, so browsers
 * load them without the backend (docs/features/storage.md). Empty: from the backend.
 */
export const STORAGE_URL = new InjectionToken<string>('STORAGE_URL', {
  factory: () => '',
});

/** The backend is in external mode (docs/auth/external-auth.md): users log in at its login server (Keycloak). */
export const EXTERNAL_AUTH = new InjectionToken<boolean>('EXTERNAL_AUTH', {
  factory: () => false,
});

/** External mode: this frontend's client at the login server, from `config.json`. Empty: the backend's. */
export const AUTH_CLIENT_ID = new InjectionToken<string>('AUTH_CLIENT_ID', {
  factory: () => '',
});

/**
 * The Unobase client for this app. Cookie mode: the session is an HttpOnly cookie set by the backend, so no token is
 * handled here (a backend on another origin must be on the same site, e.g. api.example.com for app.example.com).
 * External mode: the login server's access token, kept for the tab and refreshed by the client.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient<DemoFunctions, DemoEndpoints> = createClient<
    DemoFunctions,
    DemoEndpoints
  >({
    auth: inject(EXTERNAL_AUTH) ? 'external' : 'cookie',
    backendUrl: inject(BACKEND_URL),
    storageUrl: inject(STORAGE_URL),
    clientId: inject(AUTH_CLIENT_ID) || undefined,
    // Dates as Temporal values, as the types say (docs/database/types.md).
    values,
  });
}
