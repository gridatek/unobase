import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, UnobaseClient } from '@unobase/client';

import type { DemoEndpoints, DemoFunctions } from './api-types';

export type { LoginMethod, Passkey, StoredFile, User } from '@unobase/client';
// Generated from the database's functions and the project spec (api/openapi.yaml): unobase api-types.
export type {
  DemoEndpoints,
  DemoFunctions,
  Profile,
  Project,
  ProjectStats,
  ProjectSummary,
} from './api-types';

/**
 * The backend's URL, from `config.json` (read in main.ts, docs/deployment.md). Empty: the same origin, where nginx,
 * the dev server or the CDN forwards the API paths to the backend.
 */
export const BACKEND_URL = new InjectionToken<string>('BACKEND_URL', {
  factory: () => '',
});

/**
 * Where public files (profile pictures) are read from, from `config.json`: the public bucket or a CDN, so browsers
 * load them without the backend (docs/storage.md). Empty: from the backend.
 */
export const STORAGE_URL = new InjectionToken<string>('STORAGE_URL', {
  factory: () => '',
});

/**
 * The Unobase client for this app. Cookie mode: the session is an HttpOnly cookie set by the backend, so no token is
 * handled here (a backend on another origin must be on the same site, e.g. api.example.com for app.example.com).
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient<DemoFunctions, DemoEndpoints> = createClient<
    DemoFunctions,
    DemoEndpoints
  >({
    auth: 'cookie',
    baseUrl: inject(BACKEND_URL),
    storageUrl: inject(STORAGE_URL),
  });
}
