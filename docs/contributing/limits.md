# The limits of Unobase, found by building apps

> Status: from `projects/accounts` and `projects/shop`, `projects/helpdesk` (realtime channels, logging out at once across apps) and `projects/partner` (an app of another company, through the consent page). Filled as more example apps are built.

See also: [login-server.md](../auth/login-server.md) · [external-auth.md](../auth/external-auth.md) · [architecture.md](architecture.md)

## Why

The demo (`projects/demo`) shows each feature on its own. Real companies have several apps that share their users, each with its own roles, and data that lives in one app and matters in another. Example apps built as a user would build them, each as its own project, show where Unobase stops helping, and what that costs the app's code.

| Project | What it is | What it uses |
|---|---|---|
| `projects/accounts` | The company's login server | `auth.login-server`, login and consent pages, the allowed apps |
| `projects/shop` | An app of the company, logging in on accounts | External mode, its own roles, RLS, a public product picture, an email job per order, a realtime message per status change, back-channel logout |
| `projects/helpdesk` | Another app of the company, logging in on accounts | External mode, its own roles (agents), RLS, a realtime channel per ticket (new messages, who is there, typing) and one for the agents, private files in the messages, `ub.user_email`, back-channel logout |
| `projects/partner` | An app of another company, "Log in with your company account" | Registered on accounts as not trusted: the consent page, remembered, withdrawn on the account page; its own roles; no back-channel logout |
| `projects/meta-dashboard` | The company's dashboards on one page, logging in on accounts | External mode, its own roles, RLS |
| `projects/company-e2e` | Playwright through them | CI job "company apps" |

## What worked as is

- **Single sign-on, and roles of its own:** the shop runs in external mode with five settings, and its SQL checks `ub.has_role('admin')` as in default mode: the role is the shop's to give.
- **Logging out everywhere at once:** logging out on accounts cut the shop's token within the same second (back-channel logout), with no code in the shop's backend.
- **The framework's SQL from the app's functions:** `ub.send_email_to_user`, `ub.notify_user`, `ub.is_my_public_file` and `public_path` worked from the shop's functions, on users copied from another app.
- **Several projects side by side:** each project from `unobase init` has its own ports (`102xx`, `103xx`, `104xx`), so the stacks run at once.
- **Single sign-on:** logged in to the shop, a user logging in to the helpdesk goes to accounts and straight back, without a form.
- **Channels, and logging out across apps:** a ticket's channel shows who is there and who is typing, with no code besides who may join and `presenceState` ("an agent is here" from the role, not from the page). Logging out on accounts closed the customer's helpdesk WebSocket within the second (back-channel logout): the agent saw the customer leave, the customer's page got the `4401` and showed it was logged out, and the shop refused the token too. No code for it in either backend.
- **An app of another company:** registered with `trusted => false`, the partner got the consent page with no code of its own; a refusal came back as `access_denied` (`client.external.loginError()`), an approval was remembered, and the account page listed it (and not the company's own apps) and took it back. The company's admin, an admin in the shop, isn't one at the partner.

## Limits found

Each with what the example does about it, and what would fix it.

### A stale session cookie is anonymous, not a 401

A refused Bearer token is a **401** on every path but `/api/auth/*`, and the client ends its session and calls `client.onLoggedOut` ([authentication.md](../auth/authentication.md#a-refused-token)): the shop uses that. A stale session **cookie** stays anonymous (browsers send it to public files and the login page). The client knows it had a user, so it calls `onLoggedOut` on their first 401.

- **What it costs now, little:** a SQL function answers it 401 too, as every caller without a login. Only a `@public` function sees a visitor; a page that shows one asks `authClient.getSession()`.

### OUT arguments aren't exposed

A function with OUT arguments isn't exposed at `/api/rpc` (a single OUT argument returns a bare value, several a record).

- **Instead:** `RETURNS TABLE (…)` (exposed: an array of objects of its columns, typed by `unobase types`), or a table's or a view's rows.

### Type hints are promises

PostgreSQL has no `NOT NULL` on a composite type's fields, nor on the columns of `RETURNS TABLE` or of a view. The types come from [Supabase's generator](../database/types.md#what-may-be-null), which reads a view to know, and believes a comment that says `@notNull`. A composite type's fields are always `| null`, and a function's result never, which it can be.

- **Checked in dev mode only:** the backend's log says when a function's answer isn't what it declares ([hints](../database/openapi.md#hints)). A function never called there isn't checked.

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
- **What does stop the token:** banning the user, taking the app's access back on the account page (apps of other companies), `ub.disable_client`. For one user whose device was stolen, in SQL, after they changed their password: `DELETE FROM ub.oauth_refresh_tokens WHERE user_id = '…'`.

### No page for every app's roles at once

Each app gives its own roles, as with Better Auth ([login-server.md](../auth/login-server.md#roles)): making someone an admin of the shop and an agent of the helpdesk is done in both, once they have logged in to each. The local seeds make the admin's copy in each app, with the id accounts' seed gives them.

### Anyone can lock someone's login by password

10 wrong passwords in a row lock an account's login by password for 15 minutes ([authentication.md](../auth/authentication.md#endpoints-and-sessions)): who knows its email can do it on purpose, again and again.

- **Instead:** the other ways to log in aren't locked (a code by email, a passkey, a login provider), and a reset link ends the lock.

### Anyone can use up someone's emails for an hour

5 emails of a kind an hour go to an address ([authentication.md](../auth/authentication.md#email-verification-and-password-reset)): who asks for 5 login codes with someone's address keeps them from asking for another until the hour ends. Without that limit, their inbox would fill up instead.

- **Instead:** the last code sent works for its 15 minutes, each kind has its own count (a reset link still leaves), and the other ways to log in need no email.
