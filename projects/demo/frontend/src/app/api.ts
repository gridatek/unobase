import { Injectable } from '@angular/core';
import { createClient, MonobaseClient } from '@monobase-dev/client';

export type { StoredFile, User } from '@monobase-dev/client';

export interface Project {
  id: string;
  owner_id: string;
  name: string;
  created_at: string;
}

/** The demo's exposed SQL functions (db/functions), to type `api.client.rpc`. */
export interface DemoFunctions {
  hello: { args: { name?: string }; returns: string };
  create_project: { args: { project_name: string }; returns: Project };
  list_my_projects: { args: {}; returns: Project[] };
  delete_project: { args: { project_id: string }; returns: boolean };
}

/**
 * The Monobase client for this app, on the same origin (nginx or the dev server proxies to the backend).
 * Cookie mode: the session is an HttpOnly cookie set by the backend, so no token is handled here.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: MonobaseClient<DemoFunctions> = createClient<DemoFunctions>({
    auth: 'cookie',
  });
}
