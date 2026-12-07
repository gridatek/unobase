import type { Piece } from '@unobase/core';

import { adminRoutes } from './routes.ts';

/**
 * The admin piece (docs/admin.md): the admin API for the admin frontend, in every mode, for a logged-in user with the
 * `admin` role; in dev mode, from this machine, without logging in.
 */
export function admin(): Piece {
  return {
    name: 'admin',
    // Its own rule (adminRoutes): open in dev mode from this machine, else the admin role.
    isOpen: (path) => path.startsWith('/admin/'),
    routes({ app, config, db }) {
      adminRoutes(app, { db, project: config.db.name, devMode: config.devMode });
    },
  };
}
