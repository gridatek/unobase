# The limits of Unobase, found by building apps

> Status: from `projects/accounts` and `projects/shop`, `projects/helpdesk` (live channels, logging out at once across apps) and `projects/partner` (an app of another company, through the consent page). Filled as more example apps are built.

See also: [login-server.md](../auth/login-server.md) · [external-auth.md](../auth/external-auth.md) · [architecture.md](architecture.md)

## Why

The demo (`projects/demo`) shows each feature on its own. Real companies have several apps that share their users, roles given per app, and data that lives in one app and matters in another. Example apps built as a user would build them, each as its own project, show where Unobase stops helping, and what that costs the app's code.

| Project | What it is | What it uses |
|---|---|---|
| `projects/accounts` | The company's login server | `auth.login-server`, login and consent pages, the allowed apps, an admin page for roles per app |
| `projects/shop` | An app of the company, logging in on accounts | External mode, roles from the token, RLS, a public product picture, an email job per order, a realtime event per status change, back-channel logout |
| `projects/helpdesk` | Another app of the company, logging in on accounts | External mode, roles from the token (agents), RLS, events on a ticket's channel and the agents' channel, a live channel per ticket (presence, typing), `ub.user_email`, back-channel logout |
| `projects/partner` | An app of another company, "Log in with your company account" | Registered on accounts as not trusted: the consent page, remembered, withdrawn on the account page; no roles from the company; no back-channel logout |
| `projects/company-e2e` | Playwright through the four | CI job "company apps" |

## What worked as is

- **Single sign-on and roles per app:** the shop runs in external mode with six settings, and its SQL checks `ub.has_role('admin')` as in default mode; the role comes from accounts, given there on a page.
- **Logging out everywhere at once:** logging out on accounts cut the shop's token within the same second (back-channel logout), with no code in the shop's backend.
- **The framework's SQL from the app's functions:** `ub.send_email_to_user`, `ub.notify_user`, `ub.is_my_public_file` and `public_path` worked from the shop's functions, on users copied from another app.
- **Several projects side by side:** each project from `unobase init` has its own ports (`102xx`, `103xx`, `104xx`), so the stacks run at once.
- **Single sign-on:** logged in to the shop, a user logging in to the helpdesk goes to accounts and straight back, without a form.
- **Live channels, and logging out across apps:** a ticket's live channel shows who is there and who is typing, with no SQL besides `ub.realtime_authorize` and `ub.realtime_presence_state` ("an agent is here" from the role, not from the page). Logging out on accounts closed the customer's helpdesk WebSocket within the second (back-channel logout): the agent saw the customer leave, the customer's page got the `4401` and showed it was logged out, and the shop refused the token too. No code in either backend.
- **An app of another company:** registered with `trusted => false`, the partner got the consent page with no code of its own; a refusal came back as `access_denied` (`client.external.loginError()`), an approval was remembered, and the account page listed it (and not the company's own apps) and took it back. The company's admin, an admin in the shop, has no roles at the partner.

## Limits found

Each with what the example does about it, and what would fix it.

### A stale session cookie is anonymous, not a 401

A refused Bearer token is a **401** on every path but `/api/auth/*`, and the client ends its session and calls `client.onLoggedOut` ([authentication.md](../auth/authentication.md#a-refused-token)): the shop uses that. A stale session **cookie** stays anonymous (browsers send it to public files and the login page).

- **What it costs now, little:** a SQL function answers it 401 too, as every caller without a login. Only a `@public` function sees a visitor; a page that shows one asks `auth.me()`.

### OUT arguments aren't exposed

A function with OUT arguments isn't exposed at `/rpc` (a single OUT argument returns a bare value, several a record).

- **Instead:** `RETURNS TABLE (…)` (exposed: an array of objects of its columns, typed inline in the OpenAPI document and by `unobase types`), or a row type. accounts' admin functions use `RETURNS TABLE`.

### Type hints are promises

PostgreSQL has no `NOT NULL` on a composite type's fields, nor on `RETURNS TABLE` columns: `unobase types` types them `| null` unless a comment says `@not-null`, and `jsonb` as `unknown` unless it says `@schema` ([openapi.md](../database/openapi.md#hints)). The shop's, the helpdesk's and accounts' types use them.

- **Fix:** nothing checks that the function keeps the hint; a check in the tests, or at `unobase types`, would.

### Seeds can't read settings

A seed is plain SQL: the shop's registration on accounts (`register_client`) writes its addresses once. The back-channel URL differs between environments: the local seed uses `localhost`, and other environments need their own seed.

- **Out of scope:** how a project gets each environment's addresses into SQL is its own choice. The example apps use plain seeds.

### No backend or frontend from `unobase init`

`unobase init` makes the project's `unobase/` folder only, its settings and its SQL (the builder's stack is theirs). The backend is the builder's, with the `@unobase` packages ([backend.md](../get-started/backend.md)); the frontend too. The example apps copied the demo's Angular scaffolding: `project.json`, `main.ts` with `loadConfig`. About ten files of boilerplate per app.

- **Out of scope:** the backend and the frontend are the project's own. The example apps share their scaffolding by copy.

### An app's refresh token outlives the logout

Logging out on accounts, or a new password, ends the sessions there, not the refresh tokens the apps hold: Better Auth keeps those asked with `offline_access`, for 30 days, renewed at each use. The tables are its own, so this is too.

- **An app with Unobase's client:** nothing to do. The new token no longer names a session (`sid`), and the client logs its user out ([login-server.md](../auth/login-server.md#logging-out)).
- **An app without it** (another company's, a mobile app) must do the same, or its user stays logged in. So does whoever copied a refresh token: a logout doesn't stop them.
- **What does stop the token:** banning the user, taking the app's access back on the account page, `ub.disable_client`.

### Roles reach an app at its next token

A role given on accounts reaches the shop when its next token is made: the user logs out and in, or waits up to 5 minutes. Documented ([login-server.md](../auth/login-server.md#roles-per-app)), but felt in the app: the admin page can't say "now".

- **Fix:** when a role in an app changes, end that user's tokens for the app (like a back-channel logout, but only a refresh), or let the app refresh at once.

### Login attempts are limited per address, not per account

The limits count per browser address (`auth.rate-limit.login`, [login-server.md](../auth/login-server.md#limits-per-address)): an attacker with many addresses can still try one account's password without limit.

- **Fix:** a limit per account too: failed logins counted per email, with a growing wait between attempts.

### A removed seed breaks existing local databases

Removing a repeatable seed that already ran makes Flyway refuse the database ("applied migration not resolved locally"). Locally: `npx unobase db-reset`.

- **Fix:** none needed before v1; after, a documented way to retire a seed (`ignoreMigrationPatterns: *:missing` for seeds).
