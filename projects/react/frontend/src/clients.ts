import { passkeyClient } from '@better-auth/passkey/client';
import { createClient, loadConfig } from '@unobase/client';
import { adminClient, organizationClient, twoFactorClient, usernameClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

import type { Database } from './types';

/** The SQL functions, files and events of the project, as the logged-in user. */
export const unobase = createClient<Database>(await loadConfig());

/** Accounts and logins: Better Auth's own client, on the same session. */
export const authClient = createAuthClient({
  ...unobase.authOptions,
  plugins: [twoFactorClient(), passkeyClient(), adminClient(), organizationClient(), usernameClient()],
});
