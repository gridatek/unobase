import { inject, Injectable, InjectionToken } from '@angular/core';
import { createClient, type FrontendConfig, type UnobaseClient } from '@unobase/client';

export type { User } from '@unobase/client';

/** `config.json` (read in main.ts, docs/deploy/README.md): this app's name, and where the backend is. */
export const CONFIG = new InjectionToken<Partial<FrontendConfig>>('CONFIG', {
  factory: () => ({}),
});

/** Better Auth's client answers `{ data, error }`: the data, or the error thrown. */
export async function answer<A extends { data: unknown; error: { message?: string; statusText: string } | null }>(
  call: Promise<A>,
): Promise<Extract<A, { error: null }>['data']> {
  const { data, error } = await call;
  if (error) throw new Error(error.message ?? error.statusText);
  return data;
}

/**
 * The client for the login server's own pages. Cookie mode: the login server's session is the cookie, which its
 * authorize endpoint reads when an app sends the user here (docs/auth/login-server.md).
 */
@Injectable({ providedIn: 'root' })
export class Api {
  readonly client: UnobaseClient = createClient({
    auth: 'cookie',
    ...inject(CONFIG),
  });
}
