// The dev server forwards /admin to the project's backend (docs/admin.md): the demo's by default, another with
// UB_ADMIN_BACKEND_URL, e.g. UB_ADMIN_BACKEND_URL=http://localhost:10301 npx nx serve admin-frontend for the shop.
// The backend answers only in dev mode, and only from this machine.
export default {
  '/admin': { target: process.env.UB_ADMIN_BACKEND_URL || 'http://localhost:10101', secure: false },
};
