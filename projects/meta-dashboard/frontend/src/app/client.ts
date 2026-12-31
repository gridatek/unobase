import { createClient, loadConfig } from '@unobase/client';

import type { Database } from './types';

/** This app's name, and where the backend is (unobase frontend-config writes it). */
const config = await loadConfig();

/** As a logged-in user of the company: they log in on its login server (external mode, docs/auth/external-auth.md). */
export const client = createClient<Database>({ ...config, auth: 'external' });

/** A project, with where its dashboards are: `fn.my_projects`. */
export type Project = Database['fn']['Functions']['my_projects']['Returns'][number];
