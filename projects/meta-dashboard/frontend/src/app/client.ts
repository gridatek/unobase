import { createClient, loadConfig } from '@unobase/client';

import type { Database } from './types';

/** Where the backend is (unobase frontend-config writes it). */
const { backendUrl } = await loadConfig();

/** As a logged-in user of the company: they log in on its login server (external mode, docs/auth/external-auth.md). */
export const client = createClient<Database>({ backendUrl, auth: 'external' });

/** A project, with where its dashboards are: `fn.my_projects`. */
export type Project = Database['fn']['Functions']['my_projects']['Returns'][number];
