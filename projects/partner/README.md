# partner

An app of **another company**, "Partner Rewards", with "Log in with your company account": its users log in on the
company's login server, [`accounts`](../accounts) (external mode, docs/auth/external-auth.md), where it is registered as not
trusted. Each user allows it first, on the consent page there, and can take that back on their account page
(docs/auth/login-server.md, "Apps of other companies"). An example project, with accounts, [`shop`](../shop),
[`helpdesk`](../helpdesk) and [`company-e2e`](../company-e2e), of apps built together on Unobase
([docs/contributing/limits.md](../../docs/contributing/limits.md)).

- **Its SQL**: each user's wishlist, their own only (`unobase/db/migrations`, `unobase/db/functions`).
- **Its page** (`frontend/`): log in (the consent page the first time), the wishlist, and the user's roles here, whatever
  they are in the company's own apps.
- **Its admin routes** (`/api/admin`, docs/features/admin.md): its own admin, `partner.admin@accounts.localhost` on this
  machine, gives its users their roles here. No page for it: the tests call them.
- **No back-channel logout**: another company's app may not offer one. Logged out on the login server, or its access
  taken back, the partner keeps its access token until it expires: 1 minute, registered so on accounts
  (`access_token_seconds`, docs/auth/login-server.md).

## Run it

Start `accounts` first, then:

```bash
npx nx dev partner-backend     # the services in Docker, the migrations, then the backend
npx nx serve partner-frontend  # the frontend, in another terminal
```

- The page: http://localhost:10500
- API: http://localhost:10501

The backend reaches accounts at its local address (`http://localhost:10201/api/auth`), as another company's app would through
its public address.
