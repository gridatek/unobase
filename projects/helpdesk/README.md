# helpdesk

One of the company's apps: its users log in on the company's login server, [`accounts`](../accounts) (external mode,
docs/auth/external-auth.md), and the helpdesk gives its own roles: its agents. An example project, with
accounts, [`shop`](../shop) and [`company-e2e`](../company-e2e), of apps built together on Unobase
([docs/contributing/limits.md](../../docs/contributing/limits.md)).

- **Its SQL**: tickets and their messages, with their row-level security, a customer's own tickets or any for an agent
  (`unobase/db/migrations`); each new message is sent to the ticket's channel, and each new or updated ticket to the
  agents' channel (`ub.publish_changes`, in `unobase/db/functions`). The customer's address, for the agents:
  `ub.user_email`.
- **Its channels** (`backend/src/channels.ts`): who may join each one, and "an agent is here" from the role, not the page.
- **Its files** (`backend/src/buckets.ts`): a message may have one, private, that the ticket's customer and the agents
  open (docs/features/storage.md).
- **Its page** (`frontend/`): log in, open a ticket, my tickets, and for its agents every ticket. On a ticket, the
  messages arrive at once, and the page shows who else is there and who is typing (docs/features/realtime.md).
- **Logged out on the login server**: its backend hears at once (back-channel logout) and closes the session's
  realtime connections: the agent sees the customer leave, and the customer's page knows it was logged out, without a click.

## Run it

Start `accounts` first, then:

```bash
npx nx dev helpdesk-backend     # the services in Docker, the migrations, then the backend
npx nx serve helpdesk-frontend  # the frontend, in another terminal
```

- The page: http://localhost:10400 (the company's admin, `admin@accounts.localhost`, is an agent)
- API: http://localhost:10401
- Its [dashboard](../dashboard/README.md#the-dashboards-of-the-shop-and-the-helpdesk): `npx nx serve dashboard-frontend --configuration=helpdesk`, then http://localhost:10408

The backend reaches accounts at its local address (`http://localhost:10201/api/auth`), as another company app would through
its public address.
