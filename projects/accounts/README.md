# accounts

The company's login server (docs/auth/login-server.md): its users log in here for every app of the company, here
[`shop`](../shop) and [`helpdesk`](../helpdesk), and apps of other companies the users allow, here
[`partner`](../partner). An example project, with those and [`company-e2e`](../company-e2e), of apps built together on
Unobase ([docs/contributing/limits.md](../../docs/contributing/limits.md)).

- `auth.login-server: true`: it signs the apps' tokens.
- **Its page** (`frontend/`): the login page the apps send their users to, the consent page for apps of other
  companies, the apps the user allowed, and for the admins, the users' roles in each app.
- **Its SQL**: the admins' functions (`unobase/db/functions/R__2_020_admin.sql`); locally, its admin
  (`admin@accounts.localhost` / `correct-horse-battery`, an admin of the shop and an agent of the helpdesk) and the
  apps' registrations, with back-channel logout (`unobase/db/seeds/local`).

## Run it

```bash
npx nx dev accounts-backend     # the services in Docker, the migrations, then the backend
npx nx serve accounts-frontend  # the frontend, in another terminal
```

- The page: http://localhost:10200
- API: http://localhost:10201 (its issuer for the apps: http://localhost:10201/api/auth)
- Emails: http://localhost:10205 (Mailpit)

Then start the shop (`../shop`), the helpdesk (`../helpdesk`) and the partner (`../partner`): they log in here.
