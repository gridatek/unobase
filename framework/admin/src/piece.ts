import type { Piece } from '@unobase/core';

import { adminRoutes } from './routes.ts';

/**
 * The admin piece (docs/admin.md): the admin API for the admin frontend. Dev mode only, from this machine only; no
 * login of its own yet.
 */
export function admin(): Piece {
  return {
    name: 'admin',
    isOpen: (path) => path.startsWith('/admin/'),
    routes({ app, config, db }) {
      if (config.devMode) adminRoutes(app, { db, project: config.db.name });
    },
  };
}
