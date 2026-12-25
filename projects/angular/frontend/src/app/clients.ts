import { passkeyClient } from '@better-auth/passkey/client';
import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import { adminClient, twoFactorClient } from 'better-auth/client/plugins';

import { type AngularFunctions, values } from '../types';

/** Where the backend is (unobase frontend-config writes it). */
const { backendUrl } = await loadConfig();

/** The SQL functions and files of the project, as the logged-in user; the admin's endpoints. */
export const unobase = createClient<AngularFunctions>({ backendUrl, values });

/** Accounts and logins: Better Auth's own client, on the same session. */
export const authClient = createAuthClient({
  ...unobase.authOptions,
  plugins: [adminClient(), twoFactorClient(), passkeyClient()],
});

/** Better Auth's client answers `{ data, error }`: its error's text, or empty. */
export function refusal({ error }: { error: { message?: string; statusText: string } | null }): string {
  return error ? (error.message ?? error.statusText) : '';
}
