import type { Feature } from '@unobase/core';
import { checkOptions } from '@unobase/core/internal';

import { pageRoutes, readPage } from './page.ts';
import { adminRoutes } from './routes.ts';

export interface AdminFeatureOptions {
  /** Serve the admin frontend at `/admin/` (its build, in the package). Default: true. */
  page?: boolean;
}

/**
 * The admin feature (docs/features/admin.md): the admin API at `/api/admin/`, in every mode, for a logged-in user with the `admin`
 * role (in dev mode on the developer's machine, without logging in); and the admin frontend at `/admin/`.
 */
export function admin(options: AdminFeatureOptions = {}): Feature {
  checkOptions('admin', options, { page: true });
  return {
    name: 'admin',
    // The page holds no data; the API has its own rule (adminRoutes): open in dev mode on the developer's machine, else the role.
    isOpen: (path) => path === '/admin' || path.startsWith('/admin/') || path.startsWith('/api/admin/'),
    routes({ app, config, db }) {
      adminRoutes(app, {
        db,
        project: config.db.name,
        devMode: config.devMode,
        environment: config.environment,
        tokenRoles: Boolean(config.auth.external?.rolesClaim),
      });
      const page = options.page === false ? null : readPage();
      if (page) pageRoutes(app, page, { authClientId: config.adminFrontend.authClientId });
    },
  };
}
