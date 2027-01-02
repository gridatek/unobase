import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import { anonymousClient } from 'better-auth/client/plugins';

import type { Database } from '../../shared/types';

/** The SQL functions and the channels. */
export const unobase = createClient<Database>(await loadConfig());

/** Guests and accounts: Better Auth's own client, on the same session. */
export const authClient = createAuthClient({ ...unobase.authOptions, plugins: [anonymousClient()] });
