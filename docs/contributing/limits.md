# The limits of Unobase, found by building apps

> Status: from `projects/accounts` and `projects/shop`, `projects/helpdesk` (live channels, logging out at once across apps) and `projects/partner` (an app of another company, through the consent page). Filled as more example apps are built.

See also: [login-server.md](../auth/login-server.md) · [external-auth.md](../auth/external-auth.md) · [architecture.md](architecture.md)

## Why

The demo (`projects/demo`) shows each feature on its own. Real companies have several apps that share their users, roles given per app, and data that lives in one app and matters in another. Example apps built as a user would build them, each as its own project, show where Unobase stops helping, and what that costs the app's code.

| Project | What it is | What it uses |
|---|---|---|
| `projects/accounts` | The company's login server | `auth.login-server`, login and consent pages, the allowed apps, an admin page for roles per app |
| `projects/shop` | An app of the company, logging in on accounts | External mode, roles from the token, RLS, a public product picture, an email job per order, a realtime event per status change, back-channel logout |
| `projects/helpdesk` | Another app of the company, logging in on accounts | External mode, roles from the token (agents), RLS, events on a ticket's channel and the agents' channel, a live channel per ticket (presence, typing), `ub_auth.user_email`, back-channel logout |
| `projects/partner` | An app of another company, "Log in with your company account" | Registered on accounts as not trusted: the consent page, remembered, withdrawn on the account page; no roles from the company; no back-channel logout |
| `projects/company-e2e` | Playwright through the four | CI job "company apps" |

## What worked as is

- **Single sign-on and roles per app:** the shop runs in external mode with six settings, and its SQL checks `ub_auth.has_role('admin')` as in default mode; the role comes from accounts, given there on a page.
- **Logging out everywhere at once:** logging out on accounts cut the shop's token within the same second (back-channel logout), with no code in the shop's backend.
- **The framework's SQL from the app's functions:** `ub_email.send_to_user`, `ub_realtime.notify_user`, `ub_storage.is_my_public_file` and `public_path` worked from the shop's functions, on users copied from another app.
- **Several projects side by side:** each project from `unobase init` has its own ports (`102xx`, `103xx`, `104xx`), so the stacks run at once.
- **Single sign-on:** logged in to the shop, a user logging in to the helpdesk goes to accounts and straight back, without a form.
- **Live channels, and logging out across apps:** a ticket's live channel shows who is there and who is typing, with no SQL besides `protected.realtime_authorize`. Logging out on accounts closed the customer's helpdesk WebSocket within the second (back-channel logout): the agent saw the customer leave, the customer's page got the `4401` and showed it was logged out, and the shop refused the token too. No code in either backend.
- **An app of another company:** registered with `trusted => false`, the partner got the consent page with no code of its own; a refusal came back as `access_denied` (`client.auth.loginError()`), an approval was remembered, and the account page listed it (and not the company's own apps) and took it back. The company's admin, an admin in the shop, has no roles at the partner.

## Limits found

Each with what the example does about it, and what would fix it.

### A stale session cookie is anonymous, not a 401

A refused Bearer token is a **401** on every path but `/auth/*`, and the client ends its session and calls `client.auth.onLoggedOut` ([authentication.md](../auth/authentication.md#a-refused-token)): the shop uses that. A stale session **cookie** stays anonymous (browsers send it to public files and the login page), so in cookie mode a function sees an anonymous caller.

- **The shop:** its functions say "You must be logged in", and the page asks `auth.me()`.

### OUT arguments aren't exposed

A function with OUT arguments isn't exposed at `/rpc` (a single OUT argument returns a bare value, several a record).

- **Instead:** `RETURNS TABLE (…)` (exposed: an array of objects of its columns, typed inline in the OpenAPI document and by `unobase api-types`), or a row type. accounts' admin functions use `RETURNS TABLE`.

### Type hints are promises

PostgreSQL has no `NOT NULL` on a composite type's fields, nor on `RETURNS TABLE` columns: `unobase api-types` types them `| null` unless a comment says `@not-null`, and `jsonb` as `unknown` unless it says `@schema` ([openapi.md](../database/openapi.md#hints)). The shop's, the helpdesk's and accounts' types use them.

- **Fix:** nothing checks that the function keeps the hint; a check in the tests, or at `unobase api-types`, would.

### Presence state is what the browser says

A presence member carries its user id, checked by the backend, and a state the page sends. The helpdesk's page sends `{ "agent": true }` for an agent, to show "an agent is here": any customer's page could send the same. The channel itself is protected (`protected.realtime_authorize`), the state isn't.

- **The helpdesk:** the state is only a label; nothing relies on it. Who wrote a message comes from SQL (`from_agent`, set by `reply`).
- **Fix:** the backend adds checked facts to each member (its roles, as `ub_auth.roles()` gives them), or a hook such as `protected.realtime_presence_state(channel, state)`, run as the user, that may change or refuse the state.

### Taking an app's access back doesn't end its open session

Withdrawn on the account page, the partner's open tab kept working: its access token stays valid until it expires (5 minutes). Its refresh token stops working, so a reload logs it out. The same after logging out on accounts: the partner has no back-channel logout (another company's app may not offer one), and keeps its access token until it expires.

- **The partner:** nothing to do; documented in its README ([login-server.md](../auth/login-server.md#apps-of-other-companies-the-consent-page) says "within 5 minutes").
- **Fix:** send the app a back-channel logout for the user's sessions when access is withdrawn (when it has one); a shorter access token lifetime per app (`register_client`), for apps without one.

### The login server's limits count per address

Better Auth limits requests per address: on a login server, 30 logins from apps (`/auth/oauth2/authorize`) from one address, counted until a minute passes without any. The company E2E, with four apps, went over it in CI (all its browsers share one address) and got `429 Too many requests` on the login page. A company whose users share one public address (an office behind one NAT, a proxy that doesn't pass the browser's address) would hit it the same way.

- **The examples:** CI sets `auth.rate-limit: false` for accounts (for tests only: [configuration.md](../get-started/configuration.md)).
- **Fix:** limits as settings (per endpoint), and documenting which header carries the browser's address behind a proxy.

### Seeds can't read settings

A seed is plain SQL: the shop's registration on accounts (`register_client`) writes its addresses once. The back-channel URL differs between environments: the local seed uses `localhost`, and other environments need their own seed.

- **Out of scope:** how a project gets each environment's addresses into SQL is its own choice. The example apps use plain seeds.

### No backend or frontend from `unobase init`

`unobase init` makes the project's `unobase/` folder only, its settings and its SQL (the builder's stack is theirs). The backend is the builder's, with the `@unobase` packages ([backend.md](../get-started/backend.md)); the frontend too. The example apps copied the demo's Angular scaffolding: `project.json`, `main.ts` with `loadConfig`. About ten files of boilerplate per app.

- **Out of scope:** the backend and the frontend are the project's own. The example apps share their scaffolding by copy.

### Roles reach an app at its next token

A role given on accounts reaches the shop when its next token is made: the user logs out and in, or waits up to 5 minutes. Documented ([login-server.md](../auth/login-server.md#roles-per-app)), but felt in the app: the admin page can't say "now".

- **Fix:** when a role in an app changes, end that user's tokens for the app (like a back-channel logout, but only a refresh), or let the app refresh at once.

### A removed seed breaks existing local databases

Removing a repeatable seed that already ran makes Flyway refuse the database ("applied migration not resolved locally"). Locally: `npx unobase db-reset`.

- **Fix:** none needed before v1; after, a documented way to retire a seed (`ignoreMigrationPatterns: *:missing` for seeds).
