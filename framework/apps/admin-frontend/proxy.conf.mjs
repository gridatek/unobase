// The dev server serves the page at http://localhost:10090/admin/ and forwards /admin/api and /auth to the admin
// backend (docs/admin.md): framework/apps/admin-backend, which `nx serve admin-frontend` starts too, on the demo's
// database at http://localhost:10108. Another one: UB_ADMIN_BACKEND_PORT, e.g. the shop's admin backend
// (npx unobase admin -C projects/shop) with
//   UB_ADMIN_BACKEND_PORT=10308 npx nx serve admin-frontend --exclude-task-dependencies
// or a project's backend with the admin piece: UB_ADMIN_BACKEND_URL=http://localhost:10101. In dev mode, from this
// machine, no login is needed.
const target = process.env.UB_ADMIN_BACKEND_URL || `http://localhost:${process.env.UB_ADMIN_BACKEND_PORT || '10108'}`;

// /auth too: the login, on the same origin, so that the session cookie goes with the admin API's calls.
export default {
  '/admin/api': { target, secure: false },
  '/auth': { target, secure: false },
};
