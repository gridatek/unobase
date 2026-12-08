# shop

One of the company's apps: its users log in on the company's login server, [`accounts`](../accounts) (external mode,
docs/external-auth.md), and its admins are those given the admin role in the shop there. An example project, with
accounts and [`company-e2e`](../company-e2e), of apps built together on Unobase ([docs/limits.md](../../docs/limits.md)).

- **Its SQL**: products with a picture (a public file, docs/storage.md), orders (`unobase/db/migrations`); row-level security
  (`unobase/db/policies`); placing an order sends an email, and an admin changing its status tells the buyer at once (a realtime
  event) and by email (`unobase/db/functions`).
- **Its page** (`frontend/`): log in, the products, my orders with their live status, and for its admins, adding
  products and changing orders.
- **Logged out on the login server**: its backend hears at once (back-channel logout), and refuses the session's token.

## Run it

Start `accounts` first, then:

```bash
cd unobase
cp .env.example .env
docker compose --profile full up -d --build --wait     # or: npx unobase dev, and the frontend: npx nx serve shop-frontend
```

- The page: http://localhost:10300
- API: http://localhost:10301
- Emails: http://localhost:10305 (Mailpit)

The backend reaches accounts through the host (`host.docker.internal:10201`), as another company app would through its
public address: in Docker, and in dev mode with Docker Desktop (elsewhere, set `UB_AUTH_ISSUER` to
`http://localhost:10201/auth`).
