# accounts

The company's login server (docs/auth/login-server.md): its users log in here for every app of the company, here
[`shop`](../shop) and [`helpdesk`](../helpdesk), and apps of other companies the users allow, here
[`partner`](../partner). An example project, with those and [`company-e2e`](../company-e2e), of apps built together on
Unobase ([docs/contributing/limits.md](../../docs/contributing/limits.md)).

- `auth.login-server: true`: it signs the apps' tokens.
- **Its page** (`frontend/`): the login page the apps send their users to, the consent page for apps of other
  companies, and the apps the user allowed.
- **Its SQL**: locally, its admin (`admin@accounts.localhost` / `correct-horse-battery`; the shop's own seed makes them
  an admin there, the helpdesk's an agent and an admin) and the apps' registrations, with back-channel logout
  (`unobase/db/seeds/local`).

## Run it

```bash
npx nx dev accounts-backend     # the services in Docker, the migrations, then the backend
npx nx serve accounts-frontend  # the frontend, in another terminal
```

- The page: http://localhost:10200
- API: http://localhost:10201 (its issuer for the apps: http://localhost:10201/api/auth)
- Emails: http://localhost:10205 (Mailpit)

Then start the shop (`../shop`), the helpdesk (`../helpdesk`) and the partner (`../partner`): they log in here. So do
the [dashboards](../dashboard/README.md#the-dashboards-of-the-shop-and-the-helpdesk) of the first two, and the page that lists them
([`../meta-dashboard`](../meta-dashboard)).
