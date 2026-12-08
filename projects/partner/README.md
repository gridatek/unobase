# partner

An app of **another company**, "Partner Rewards", with "Log in with your company account": its users log in on the
company's login server, [`accounts`](../accounts) (external mode, docs/external-auth.md), where it is registered as not
trusted. Each user allows it first, on the consent page there, and can take that back on their account page
(docs/login-server.md, "Apps of other companies"). An example project, with accounts, [`shop`](../shop),
[`helpdesk`](../helpdesk) and [`company-e2e`](../company-e2e), of apps built together on Unobase
([docs/limits.md](../../docs/limits.md)).

- **Its SQL**: each user's wishlist (`unobase/db/migrations`), their own only (`unobase/db/policies`, `unobase/db/functions`).
- **Its page** (`frontend/`): log in (the consent page the first time), the wishlist, and the user's roles here: none,
  whatever they are in the company's own apps.
- **No back-channel logout**: another company's app may not offer one. Logged out on the login server, or its access
  taken back, the partner keeps its access token until it expires (5 minutes, docs/limits.md).

## Run it

Start `accounts` first, then:

```bash
cd unobase
cp .env.example .env
docker compose --profile full up -d --build --wait     # or: npx unobase dev, and the frontend: npx nx serve partner-frontend
```

- The page: http://localhost:10500
- API: http://localhost:10501

The backend reaches accounts through the host (`host.docker.internal:10201`), as another company's app would through
its public address: in Docker, and in dev mode with Docker Desktop (elsewhere, set `UB_AUTH_ISSUER` to
`http://localhost:10201/auth`).
