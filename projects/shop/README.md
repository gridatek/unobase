# shop

One of the company's apps: its users log in on the company's login server, [`accounts`](../accounts) (external mode,
docs/auth/external-auth.md), and the shop gives its own roles. An example project, with
accounts and [`company-e2e`](../company-e2e), of apps built together on Unobase ([docs/contributing/limits.md](../../docs/contributing/limits.md)).

- **Pictures** use the [products bucket](../../docs/features/storage.md#product-galleries). Admins upload up to eight images, reorder them and choose a cover. Shop keeps both sizes when the uploader's account goes away. Install `sharp` in the backend when using this example separately.
- **Its SQL**: products, pictures and orders with their row-level security
  (`unobase/db/migrations`); placing an order sends an email, and an admin changing its status tells the buyer at once (realtime)
  and by email (`unobase/db/functions`).
- **Its page** (`frontend/`): log in, the products, my orders with their live status, and for its admins, adding
  products and changing orders.
- **Logged out on the login server**: its backend hears at once (back-channel logout), and refuses the session's token.

## Run it

Start `accounts` first, then:

```bash
npx nx dev shop-backend     # the services in Docker, the migrations, then the backend
npx nx serve shop-frontend  # the frontend, in another terminal
```

- The page: http://localhost:10300
- API: http://localhost:10301
- Emails: http://localhost:10305 (Mailpit)
- Its [dashboard](../dashboard/README.md#the-dashboards-of-the-shop-and-the-helpdesk): `npx nx serve dashboard-frontend --configuration=shop`, then http://localhost:10308

The backend reaches accounts at its local address (`http://localhost:10201/api/auth`), as another company app would through
its public address.
