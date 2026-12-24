import { passkeyClient } from '@better-auth/passkey/client';
import { createClient } from '@unobase/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

import { type ReactFunctions, values } from './types';

/** Where the backend is (unobase frontend-config writes it). */
const { backendUrl } = (await (await fetch('/config.json')).json()) as { backendUrl: string };

/** Login: Better Auth's own client. Unobase's backend serves Better Auth at /auth. */
export const authClient = createAuthClient({
  baseURL: backendUrl || window.location.origin,
  basePath: '/auth',
  fetchOptions: { credentials: 'include' },
  plugins: [twoFactorClient(), passkeyClient()],
});

/** Everything else: the SQL functions, run as the user Better Auth logged in (the same cookie). */
export const unobase = createClient<ReactFunctions>({ backendUrl, values });
