// The dev server serves the page at http://localhost:10090/admin/ and forwards /admin/api and /api/auth to the admin
// (docs/features/admin.md): an example project's, by the configuration it runs with, the demo's by default:
//   npx nx serve admin-frontend               # the demo's admin backend (unobase admin), which it starts too
//   npx nx serve admin-frontend -c shop       # the shop's: demo, shop, helpdesk, partner, accounts, react
// Its address: the project's local admin-backend.url, else its backend.url (the admin feature in its backend). In dev
// mode, from this machine, no login is needed.
import { resolve } from 'node:path';

import { environmentSettings, readProjectFile } from '@unobase/core/settings';

const EXAMPLES = ['demo', 'shop', 'helpdesk', 'partner', 'accounts', 'react'];
// Nx's configuration of this task: an example's name, else Angular's own (development, production).
const configuration = process.env.NX_TASK_TARGET_CONFIGURATION;
const project = EXAMPLES.includes(configuration) ? configuration : 'demo';
const file = resolve(import.meta.dirname, '../../../projects', project, 'unobase', 'unobase.yaml');
const settings = environmentSettings(readProjectFile(file), 'local', {});
const target = settings['admin-backend.url'] || settings['backend.url'];

// /api/auth too: the login, on the same origin, so that the session cookie goes with the admin API's calls.
export default {
  '/admin/api': { target, secure: false },
  '/api/auth': { target, secure: false },
};
