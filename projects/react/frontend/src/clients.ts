import { passkeyClient } from '@better-auth/passkey/client';
import { createClient } from '@unobase/client';
import { adminClient, organizationClient, twoFactorClient, usernameClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

import { type ReactFunctions, values } from './types';

/** Where the backend is (unobase frontend-config writes it). */
const { backendUrl } = (await (await fetch('/config.json')).json()) as { backendUrl: string };

/** The SQL functions, files and events of the project, as the logged-in user. */
export const unobase = createClient<ReactFunctions>({ backendUrl, values });

/** Accounts and logins: Better Auth's own client, on the same session. */
export const authClient = createAuthClient({
  ...unobase.authOptions,
  plugins: [twoFactorClient(), passkeyClient(), adminClient(), organizationClient(), usernameClient()],
});
