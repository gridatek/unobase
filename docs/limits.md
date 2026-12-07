# The limits of Unobase, found by building apps

> Status: started 2026-12-07 with `projects/accounts` and `projects/shop`, then `projects/helpdesk` (live channels, logging out at once across apps) and `projects/partner` (an app of another company, through the consent page). Filled as more example apps are built.

See also: [login-server.md](login-server.md) · [external-auth.md](external-auth.md) · [architecture.md](architecture.md)

## Why

The demo (`projects/demo`) shows each feature on its own. Real companies have several apps that share their users, roles given per app, and data that lives in one app and matters in another. Example apps built as a user would build them, each as its own project, show where Unobase stops helping, and what that costs the app's code.

| Project | What it is | What it uses |
|---|---|---|
| `projects/accounts` | The company's login server | `UB_AUTH_LOGIN_SERVER`, login and consent pages, the allowed apps, an admin page for roles per app |
| `projects/shop` | An app of the company, logging in on accounts | External mode, roles from the token, RLS, a public product picture, an email job per order, a realtime event per status change, back-channel logout |
| `projects/helpdesk` | Another app of the company, logging in on accounts | External mode, roles from the token (agents), RLS, events on a ticket's channel and the agents' channel, a live channel per ticket (presence, typing), `ub_auth.user_email`, back-channel logout |
| `projects/partner` | An app of another company, "Log in with your company account" | Registered on accounts as not trusted: the consent page, remembered, withdrawn on the account page; no roles from the company; no back-channel logout |
| `projects/company-e2e` | Playwright through the four | CI job "company apps" |

## What worked as is

- **Single sign-on and roles per app:** the shop runs in external mode with six settings, and its SQL checks `ub_auth.has_role('admin')` as in default mode; the role comes from accounts, given there on a page.
- **Logging out everywhere at once:** logging out on accounts cut the shop's token within the same second (back-channel logout), with no code in the shop's backend.
- **The framework's SQL from the app's functions:** `ub_email.send_to_user`, `ub_realtime.notify_user`, `ub_storage.is_my_public_file` and `public_path` worked from the shop's functions, on users copied from another app.
- **Several projects side by side:** each project from `unobase create` has its own port block (`102xx`, `103xx`, `104xx`), so the stacks run at once.
- **Single sign-on:** logged in to the shop, a user logging in to the helpdesk goes to accounts and straight back, without a form.
- **Live channels, and logging out across apps:** a ticket's live channel shows who is there and who is typing, with no SQL besides `private.realtime_authorize`. Logging out on accounts closed the customer's helpdesk WebSocket within the second (back-channel logout): the agent saw the customer leave, the customer's page got the `4401` and showed it was logged out, and the shop refused the token too. No code in either backend.
- **An app of another company:** registered with `trusted => false`, the partner got the consent page with no code of its own; a refusal came back as `access_denied` (`client.auth.loginError()`), an approval was remembered, and the account page listed it (and not the company's own apps) and took it back. The company's admin, an admin in the shop, has no roles at the partner.

## Limits found

Each with what the example does about it, and what would fix it.

### A refused token ran as anonymous, not as a 401 (fixed)

A request whose token the backend refused (expired, forged, or of a session ended on the login server) ran **as anonymous**: the shop got the function's own error ("You must be logged in to order") and had to ask `auth.me()` to tell.

- **Fixed:** a refused Bearer token is now a **401** on every path but `/auth/*`, and the client ends its session and calls `client.auth.onLoggedOut` ([authentication.md](authentication.md#a-refused-token)). The shop uses that.
- **Still:** a stale session **cookie** stays anonymous (browsers send it to public files and the login page), so cookie mode can't tell.

### Functions returning `TABLE` weren't exposed (fixed)

`RETURNS TABLE (…)` wasn't exposed at `/rpc`; only `SETOF <type>` was. A function returning a few columns needed a composite type, and a type is a migration.

- **Fixed:** `RETURNS TABLE (…)` is exposed: an array of objects of its columns, typed inline in the OpenAPI document and by `unobase api-types` ([backend.md](backend.md)). accounts' admin functions use it, without a migration.
- **Still:** OUT arguments aren't exposed (a single OUT argument returns a bare value, several a record): use `RETURNS TABLE`, or a row type.

### Generated types: every field of a composite type was nullable (fixed)

PostgreSQL has no `NOT NULL` on a composite type's fields, nor on `RETURNS TABLE` columns, so `unobase api-types` typed them all `| null`, and `jsonb` as `unknown`. The frontends filled in with `!`, `?? 0` and casts (`order.id!`, `user.app_roles as AppRole[]`).

- **Fixed:** hints in the comments, `@not-null` and `@schema` ([openapi.md](openapi.md#hints)). The shop's, the helpdesk's and accounts' types use them; their frontends have no `!` or casts left for API values.
- **Still:** a hint is a promise; nothing checks that the function keeps it.

### Reading a user's email address needed `SECURITY DEFINER` (fixed)

Request roles can't read `ub_auth.users`. The shop's order lines show the buyer's address to admins, so `private.order_line` was `SECURITY DEFINER`, and had to be written carefully.

- **Fixed:** `ub_auth.user_email(user_id, role_name)` answers for the user themselves, a caller with the role, or outside a request ([authentication.md](authentication.md#a-users-email-address)). `private.order_line` is a plain function again.

### Presence state is what the browser says

A presence member carries its user id, checked by the backend, and a state the page sends. The helpdesk's page sends `{ "agent": true }` for an agent, to show "an agent is here": any customer's page could send the same. The channel itself is protected (`private.realtime_authorize`), the state isn't.

- **The helpdesk:** the state is only a label; nothing relies on it. Who wrote a message comes from SQL (`from_agent`, set by `reply`).
- **Fix:** the backend adds checked facts to each member (its roles, as `ub_auth.roles()` gives them), or a hook such as `private.realtime_presence_state(channel, state)`, run as the user, that may change or refuse the state.

### `unobase api-types` doesn't create its output folder

The first `npx unobase api-types` of a project without its frontend yet failed with `ENOENT` on `frontend/src/app/api-types.ts`.

- **Fix:** create the folder (a one-line change), or say which folder is missing.

### Taking an app's access back doesn't end its open session

Withdrawn on the account page, the partner's open tab kept working: its access token stays valid until it expires (5 minutes). Its refresh token stops working, so a reload logs it out. The same after logging out on accounts: the partner has no back-channel logout (another company's app may not offer one), and keeps its access token until it expires.

- **The partner:** nothing to do; documented in its README ([login-server.md](login-server.md#apps-of-other-companies-the-consent-page) says "within 5 minutes").
- **Fix:** send the app a back-channel logout for the user's sessions when access is withdrawn (when it has one); a shorter access token lifetime per app (`register_client`), for apps without one.

### The login server's limits count per address

Better Auth limits requests per address: on a login server, 30 logins from apps (`/auth/oauth2/authorize`) from one address, counted until a minute passes without any. The company E2E, with four apps, went over it in CI (all its browsers share one address) and got `429 Too many requests` on the login page. A company whose users share one public address (an office behind one NAT, a proxy that doesn't pass the browser's address) would hit it the same way.

- **The examples:** CI sets `UB_AUTH_RATE_LIMIT=false` for accounts (a new setting, for tests only: [configuration.md](configuration.md)).
- **Fix:** limits as settings (per endpoint), and documenting which header carries the browser's address behind a proxy.

### Apps reach each other only through the host

Each project is its own Compose stack, on its own network. The shop's backend reaches accounts at `http://host.docker.internal:10201/auth`, and accounts reaches the shop's back-channel logout at `http://host.docker.internal:10301/…`, with `extra_hosts: host.docker.internal:host-gateway` in both `compose.yaml` files. That works in Docker, and in dev mode with Docker Desktop. On Linux in dev mode, without Docker Desktop, `host.docker.internal` doesn't resolve from the host.

- **Fix:** close to what production does (public addresses), so acceptable. A `unobase` setting for "the company's other projects" could write it for you.

### Seeds can't read settings

A seed is plain SQL: the shop's registration on accounts (`register_client`) writes its addresses once. The back-channel URL differs between Docker and a backend in dev mode, and between environments; the local seed uses `host.docker.internal`, and other environments need their own seed.

- **Out of scope:** how a project gets each environment's addresses into SQL is its own choice. The example apps use plain seeds.

### The generated Compose file passed a fixed list of settings (fixed)

`unobase create`'s `compose.yaml` passed the backend a list of settings: `UB_BACKEND_URL` (the login server's issuer) wasn't in it, nor the passkey, two-factor and email login settings. A setting in `.env` that wasn't in the list silently did nothing in Docker.

- **Fixed:** the backend service reads the whole `.env` (`env_file:`), and `environment:` keeps only what differs inside Docker ([configuration.md](configuration.md#environment-variables)). accounts and shop have it too.
- **Still:** the demo's own `compose.yaml` (written by hand, with its Keycloak variants) keeps its list.

### No frontend from `unobase create`

`unobase create` makes the backend and the database only (a decision: the frontend is yours). The example apps copied the demo's Angular scaffolding: `Dockerfile`, `nginx.conf`, `write-config.sh`, `project.json`, `main.ts` with `loadConfig`. About ten files of boilerplate per app.

- **Out of scope:** the frontend is the project's own. The example apps share their scaffolding by copy.

### Roles reach an app at its next token

A role given on accounts reaches the shop when its next token is made: the user logs out and in, or waits up to 5 minutes. Documented ([login-server.md](login-server.md#roles-per-app)), but felt in the app: the admin page can't say "now".

- **Fix:** when a role in an app changes, end that user's tokens for the app (like a back-channel logout, but only a refresh), or let the app refresh at once.

### A removed seed breaks existing local databases

Removing a repeatable seed that already ran (the demo's `R__4_020_company_apps.sql`, now in accounts) makes Flyway refuse the database ("applied migration not resolved locally"). Locally: `npx unobase db-reset`.

- **Fix:** none needed before v1; after, a documented way to retire a seed (`ignoreMigrationPatterns: *:missing` for seeds).
