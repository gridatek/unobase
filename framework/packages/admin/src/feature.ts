import type { Feature } from '@unobase/core';

import { adminRoutes } from './routes.ts';

/** The admin feature (docs/features/admin.md): the admin API at `/api/admin/`, in every mode, for a user with the `admin` role. */
export function admin(): Feature {
  return {
    name: 'admin',
    routes({ app, config, db }) {
      adminRoutes(app, {
        db,
        project: config.db.name,
        tokenRoles: Boolean(config.auth.external?.rolesClaim),
        timeoutSeconds: config.functionTimeoutSeconds,
      });
    },
  };
}
