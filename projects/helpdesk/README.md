# helpdesk

One of the company's apps: its users log in on the company's login server, [`accounts`](../accounts) (external mode,
docs/auth/external-auth.md), and its agents are those given the agent role in the helpdesk there. An example project, with
accounts, [`shop`](../shop) and [`company-e2e`](../company-e2e), of apps built together on Unobase
([docs/contributing/limits.md](../../docs/contributing/limits.md)).

- **Its SQL**: tickets and their messages (`unobase/db/migrations`); row-level security, a customer's own tickets or any for an
  agent (`unobase/db/policies`); each new message is an event on the ticket's channel, and each new or updated ticket one on the
  agents' channel (`unobase/db/functions`). Who may join which channel: `protected.realtime_authorize`; "an agent is here" from the role, not the page: `protected.realtime_presence_state`. The customer's address,
  for the agents: `ub_auth.user_email`.
- **Its page** (`frontend/`): log in, open a ticket, my tickets, and for its agents every ticket. On a ticket, the
  messages arrive at once (events), and its live channel shows who else is there and who is typing (presence and
  broadcasts over WebSocket, docs/features/realtime.md), with no SQL.
- **Logged out on the login server**: its backend hears at once (back-channel logout) and closes the session's live
  connections: the agent sees the customer leave, and the customer's page knows it was logged out, without a click.

## Run it

Start `accounts` first, then:

```bash
npx nx dev helpdesk-backend     # the services in Docker, the migrations, then the backend
npx nx serve helpdesk-frontend  # the frontend, in another terminal
```

- The page: http://localhost:10400 (the company's admin, `admin@accounts.localhost`, is an agent)
- API: http://localhost:10401

The backend reaches accounts at its local address (`http://localhost:10201/auth`), as another company app would through
its public address.
