# react

A TanStack Start app on Unobase, with **[Better Auth UI](https://github.com/better-auth-ui/better-auth-ui)**'s login,
settings, organization and admin pages, unchanged: Unobase serves [Better Auth's own endpoints](../../docs/auth/better-auth.md), so what is made for Better
Auth works on it.

TanStack Start builds this example in SPA mode. TanStack Router reads the routes in `frontend/src/routes/`, and TanStack Query shares the session between screens. Serve `dist/projects/react/frontend/client/` with an `index.html` fallback and forward `/api` to the backend.

- **Its accounts:** sign up, log in, a forgotten password, a passkey, two-factor, and the settings (name, email, password,
  devices, deleting the account) are Better Auth UI's (`frontend/src/main.tsx`, its plugins; `app.tsx`, its pages at
  `/auth/*` and `/settings/*`).
- **Its login providers:** Better Auth UI's buttons and linked accounts, for each one you
  [turn on](../../docs/auth/social-login.md#providers) (`frontend/src/main.tsx`). None is on here.
- **Its users' admin** at `/admin/users`, Better Auth UI's too: ban, roles, sessions, act as a user. For the `admin` role; on
  this machine, log in as `admin@react.localhost`, password `correct-horse-battery`. The backend has the
  `admin()` feature: the endpoints ([admin.md](../../docs/features/admin.md#the-users)).
- **Its organizations**, [a plugin of Better Auth](../../docs/auth/plugins.md) given to `auth()` (`backend/src/main.ts`): Better Auth UI's
  pages at `/settings/organizations` and `/organization/<slug>/*`, invitations by email. Its tables are in a migration of the
  project (`V2__organizations.sql`), the SQL the backend gave.
- **Its usernames**, another plugin of Better Auth: one is chosen at sign-up, changed in the settings, and logs in as the email does.
  Its column is in `V4__usernames.sql`. An account made before it has none, as this machine's admin: it logs in by email, and
  the settings ask it for one at the next change.
- **Notes shared by an organization**, this app's own tab in those pages (`frontend/src/notes.tsx`): the table's policies let
  its members in, and no one else (`V3__create_organization_notes.sql`).
- **Its two clients, one session** (`frontend/src/clients.ts`): Better Auth's for the accounts, Unobase's for the rest
  ([client.md](../../docs/get-started/client.md#logging-in-better-auths-client)).
- **Its SQL:** each user's notes, their own only (`unobase/db`).
- **Its API's documentation**, in dev mode, at `/api/docs` ([openapi.md](../../docs/database/openapi.md)): the endpoints and its SQL
  functions. The backend's log says when a function doesn't answer what its types say.
- **One address:** the frontend's dev server forwards `/api` to the backend (`frontend/vite.config.ts`).

## Run it

```bash
npx nx dev react-backend     # the services in Docker, the migrations, then the backend
npx nx serve react-frontend  # the frontend, in another terminal
```

- The page: http://localhost:10600
- API: http://localhost:10601, its documentation at http://localhost:10600/api/docs
- The emails (Mailpit): http://localhost:10605

Its browser tests, with both running:

```bash
E2E_MAILPIT_URL=http://localhost:10605 npx nx run react-e2e:e2e
```
