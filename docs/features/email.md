# Email

> Status: built: sending from SQL (or code) through background jobs, over SMTP; Mailpit catches everything locally. The verification and password reset emails use it ([authentication.md](../auth/authentication.md#email-verification-and-password-reset)).

See also: [translations.md](translations.md) · [jobs.md](jobs.md) · [authentication.md](../auth/authentication.md) · [configuration.md](../get-started/configuration.md)

An email has a template of one of two kinds: Unobase's, in `email.built-in`, which work without one, and yours, in `email.custom`. The names of Unobase's start with `ub-`, and yours can't: a name says whose email it is.

## Built-in emails

Those that Unobase sends itself: an address to confirm, a password to reset, a login code… They have a default text, in English. To change one, edit `email.built-in` in `unobase/unobase.yaml`. Keep `jobs()` and `email()` in the worker’s features. The settings work across Hono, Express, Fastify, NestJS and standalone workers.

**In several languages:** one template, and a file of texts per locale ([translations.md](translations.md#the-emails)), as the [demo](https://github.com/gridatek/unobase/tree/main/projects/demo/unobase) does.

To add HTML while keeping the default subject and plain text, set just `html-file`.

```yaml
# unobase/unobase.yaml
email:
  built-in:
    ub-verification:
      html-file: emails/verification.html
```

```html
<!-- unobase/emails/verification.html -->
<h1>Welcome to Acme</h1>
<p>Confirm that {{ to }} is your email address within 24 hours.</p>
<a href="{{ link }}">Confirm my email</a>
```

For short messages, write HTML directly in YAML. This example replaces all three parts of the login email.

```yaml
email:
  built-in:
    ub-email-login:
      subject: Sign in to Acme
      text: |
        Your code is {{ code }}. It expires in 15 minutes.
        You can also sign in at {{ link }}
      html: |
        <p>Your code is <strong>{{ code }}</strong>. It expires in 15 minutes.</p>
        <a href="{{ link }}">Sign in to Acme</a>
```

Each field is optional. Choose either `html` or `html-file` for one message. A subject is a single line of up to 998 characters without template variables. In `text` and HTML, use `{{ to }}` for the recipient, `{{ link }}` for the full URL and `{{ appUrl }}` for the app's address, for a logo or another page: `{{ appUrl }}/help`. Unobase escapes substituted values in HTML. Use quoted attributes for links.

| Key under `email.built-in` | Destination of `{{ link }}` | Extra variable |
| --- | --- | --- |
| `ub-verification` * | the backend, then the page asked for (`callbackURL`) | — |
| `ub-password-reset` * | the backend, then `/reset-password` | — |
| `ub-email-login` * | `/email-login` | `{{ code }}` including leading zeros |
| `ub-passkey-added` | The frontend | `{{ passkeyName }}` |
| `ub-provider-linked` | The frontend | `{{ providerName }}` |
| `ub-two-factor-enabled` | The frontend | — |
| `ub-two-factor-disabled` | The frontend | — |
| `ub-recovery-code-used` | The frontend | `{{ codesLeft }}` |
| `ub-account-exists` * | `/login` | — |
| `ub-password-changed` | The frontend | — |
| `ub-email-change` * | the backend, then the page asked for (`callbackURL`) | `{{ newEmail }}` |
| `ub-account-deleted` | The frontend | — |

\* What a user asks for: with several frontends, [each may use another one](#a-different-email-for-each-app), and its link and `{{ appUrl }}` are the one they asked from. The others are notices, of the [`main`](../get-started/configuration.md#the-apps) one.

### Apply and preview changes

1. Save any external `.html` file inside the Unobase folder. Paths are relative to `unobase.yaml`. Use the variables above in files. The CLI rejects environment references in external HTML.
2. Run `npx unobase backend-config` after editing YAML or HTML. It embeds the templates and their HTML in [`config.yaml`](../get-started/backend.md#its-emails-and-translations). Keep templates in `unobase.yaml` and use `${NAME:default}` for values that vary by environment. Run `npx unobase build` after editing translations.
3. Restart the email workers. Sign up locally and open [Mailpit](http://localhost:10105) to inspect both versions and try the link.

A [SQL hook](../auth/authentication.md#email-texts) that returns a subject supplies the entire message, with the same variables but `appUrl`: SQL has the app's name, not its address. Otherwise the worker fills in the configured fields at delivery time. The admin jobs list shows the subject queued by SQL.

## Custom emails

Those that your code sends: a template each, under a name of yours, in `email.custom`. With a line `overrides`, it isn't a new email: it [replaces a built-in one, for some apps](#a-different-email-for-each-app). Any name that doesn't start with `ub-`:

```yaml
# unobase/unobase.yaml
email:
  custom:
    new-order:
      app: dashboard                        # the app it opens; without it, the main one
      subject: Order {{ order }}
      text: |
        {{ customer }} ordered. See it: {{ appUrl }}/orders/{{ order }}
      html-file: emails/new-order.html      # or html, written here; optional
```

```ts
await ub.sendTemplate('ana@example.com', 'new-order', { order: 1042, customer: 'Ada' });
await ub.sendTemplateToUser(userId, 'new-order', { order: 1042, customer: 'Ada' }); // in their locale
```

```sql
PERFORM ub.send_template('ana@example.com', 'new-order', jsonb_build_object('order', 1042, 'customer', 'Ada'));
PERFORM ub.send_template_to_user(admin_id, 'new-order', jsonb_build_object('order', 1042, 'customer', 'Ada'));
```

- **The values** are texts or numbers, each `{{ name }}` in the subject, the text and the HTML, where they are escaped. `{{ to }}` is the recipient.
- **Its links start with `{{ appUrl }}`,** the address of the app in each environment: the [`main`](../get-started/configuration.md#the-apps) frontend, or the one that `app` names. Unobase gives it, as `{{ to }}`: your code doesn't send it.
- **`subject` and `text` are required:** there is no default one, and every client can read a text.
- **In several languages:** `{{ t.title }}`, from [`emails/translations/`](translations.md#the-emails). `sendTemplate` takes the locale after the values, `'fr'`; without one, `default-locale`.
- **Every value is needed,** in the template and in its texts of every language: whoever sends the email doesn't have to know who reads which. One that the template doesn't use is ignored.
- **The same rule in Node and in SQL.** A name that isn't there, a value that is missing, or on two lines in the subject: in Node, an error at once. SQL doesn't read `unobase.yaml`: the email's job fails with the same words, and is tried again. A subject of more than 998 characters with its values fails there in both.
- Run `npx unobase backend-config` after a change, as for [the others](#apply-and-preview-changes).

### Changing a template in use

An email is written when it is sent, by the backend that sends it: one that waits (a mail server away, a deployment going on) gets the template of that moment, with the values it was sent with.

- **A new value:** send it from your code first, deploy, then use it in the template. Or make a new template, `new-order-v2`, for what your code sends from now on.
- **A template to remove:** once nothing sends it and none waits: `SELECT count(*) FROM ub.jobs WHERE payload ->> 'template' = 'new-order' AND status IN ('pending', 'running')`.
- **An email that fails** is tried 12 times, over about 2 hours and a half: time to put the template back. After that, [run it again](admin.md#the-admin-api).

## A different email for each app

With [several frontends](../get-started/configuration.md#the-apps), a shop and its dashboard for example, what a user asks for goes back to the app they asked from. **The app says its name**, which its `config.json` has ([`unobase frontend-config`](../get-started/client.md#runtime-configuration-configjson) writes it, from `unobase.yaml`):

```ts
const client = createClient(await loadConfig()); // or, without config.json: createClient({ app: 'dashboard', backendUrl })
const authClient = createAuthClient(client.authOptions);

await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' }); // the dashboard's page
```

Where only the address differs, there is nothing to write: `{{ link }}` and `{{ appUrl }}` are the app they asked from. For another email, write it under `email.custom`, say which one it `overrides`, and give its name to the app:

```yaml
email:
  built-in:
    ub-password-reset:                     # for every app
      html-file: emails/password-reset.html
  custom:
    admin-password-reset:
      overrides: ub-password-reset         # without this line, a new email
      subject: Your dashboard password
      text: "Choose a new password: {{ link }}"
      html-file: emails/admin-password-reset.html

apps:
  dashboard:
    type: frontend
    url: https://admin.shop.com
    emails:                                # its users get this one instead
      ub-password-reset: admin-password-reset
```

- **It is sent as you wrote it:** nothing comes from `email.built-in.ub-password-reset`. Its [texts in several languages](translations.md#the-emails) are its own too, under `email.custom.admin-password-reset`.
- **`overrides` alone changes nothing:** only the apps that name the email use it. To change one for every app, write it in `email.built-in`.
- **Its variables** are those of the email it overrides, in [the list](#built-in-emails): `{{ link }}`, and `{{ code }}` for `ub-email-login`. Another one is refused. It has no `app`: it opens the one that asks.
- **An override is Unobase's to send,** and a new email your code's: `ub.sendTemplate` refuses the first, an app's `emails` the second.
- **What a user asks for** is the app's: the emails with a * in [the list](#built-in-emails). Their link opens it, and a path (`/reset-password`) is one of its pages. An address of another frontend, written in full, still works. A login with a [provider](../auth/social-login.md) stays the app's that started it, its emails too.
- **A notice is the same for every app,** and its link opens the [`main`](../get-started/configuration.md#the-apps) one: "your password was changed" may come from an admin, on a dashboard that the user never sees.
- **Nothing is guessed.** An app that gives no name is the `main` one. A name that isn't a frontend's is refused: `400 UNKNOWN_APP`.
- **Without `@unobase/client`,** send the header `Unobase-App: dashboard` to `/api/auth/*`.
- **With a [login server](../auth/external-auth.md),** these emails are its own: the same for every app that uses it.

## Sending from SQL

```sql
-- In a function or trigger: sent after the transaction commits, never if it rolls back.
PERFORM ub.send_email('ana@example.com', 'Your export is ready', 'Hello Ana, ...');
PERFORM ub.send_email('ana@example.com', 'Your export is ready', 'Hello Ana, ...', '<p>Hello <b>Ana</b>, ...</p>');

-- To a user, by id (requests can't read ub.users: this looks the address up).
PERFORM ub.send_email_to_user(project.owner_id, 'Your project is ready', 'Hello, ...');
```

| Argument | Meaning |
|---|---|
| `recipient` (`ub.send_email`) / `user_id` (`ub.send_email_to_user`) | One address, or one user |
| `subject` | One line, not empty |
| `body` | The plain text, always required: every client can read it |
| `html` | Optional: the HTML version, shown by clients that can |

- Both return the job's id and refuse invalid input (`22023`): an address that isn't one, a subject with a line break, no body, an unknown user.
- **Each email is a background job** of kind `send_email` ([jobs.md](jobs.md)): it doesn't slow the request down, it runs as whoever enqueued it, and if the mail server fails it is retried (5 s, 10 s, 20 s… 12 attempts over about 2 hours and a half), then kept as `failed` with the error. An authentication email whose link or code has ended meanwhile (15 minutes for a login code) isn't sent: `Not sent: its link or code no longer works`.
- **The accounts' emails go first** (a login code, a new password), before a newsletter's thousands and the other jobs ([what goes first](jobs.md#what-goes-first)).
- **At least once:** a crash just after sending, before the job is marked done, sends the email again. Rare, but don't put anything in an email that must happen only once.
- It takes a finished text, from `format()` in SQL or your own renderer in code. For a template in `unobase.yaml`, [`ub.send_template`](#custom-emails).
- **From Node,** the same functions, with the same arguments ([below](#sending-from-node)). The job kind `send_email` is the framework's: don't register a handler for it.

### Sending from Node

```ts
await ub.sendEmail('ana@example.com', 'Your export is ready', 'Hello Ana, ...');
await ub.sendEmail('ana@example.com', 'Your export is ready', 'Hello Ana, ...', '<p>Hello <b>Ana</b>, ...</p>');

// To a user, by id. The answer is null, and nothing is sent, when their address was made up at signup.
await ub.sendEmailToUser(project.owner_id, 'Your project is ready', 'Hello, ...');
```

Inside a `ub.db.transaction`, the email is sent with the change, or not at all ([`ub` in Node](../get-started/backend.md#ub-in-node)).

**In the demo**, creating a project emails its owner (`ub.send_email_to_user` in the trigger of `unobase/db/functions/R__2_080_project_jobs.sql`).

## The mail server

`backend` sends over **SMTP**, the standard protocol, so any provider works and switching needs no code change. There is no mail server to run in production: small self-hosted servers land in spam, and many hosts block outgoing mail.

| Environment | Mail server | What happens to emails |
|---|---|---|
| **Local** | **Mailpit** (in Docker Compose) | Caught, and shown at http://localhost:10105: nothing is really sent |
| **Production** | A **transactional email provider** (Brevo, Resend, Amazon SES, Postmark…) | Delivered to real inboxes |
| **No server set** | — | On this machine, written to the backend's log (`Unobase: email to …`). In a deployment, not sent: each is tried again for about 2 hours and a half, then stays as a failed job, and its text isn't logged, as its links and codes log in |

**In this repository's example projects,** a real SMTP server takes Mailpit's place without changing a file: set `<PROJECT>_SMTP_HOST`, `_SMTP_PORT`, `_SMTP_USERNAME`, `_SMTP_PASSWORD`, `_SMTP_SECURITY` and `_EMAIL_FROM` (e.g. `SHOP_SMTP_HOST`) when starting the backend. Deployed, they are required (port 587 and starttls by default).

| Setting | Meaning | `unobase init` writes, for this machine |
|---|---|---|
| `email.smtp.host` | The SMTP server. Not written: no email is sent (on this machine, they go to the log) | `localhost` (Mailpit) |
| `email.smtp.port` | Its port, required with a server | Mailpit's (`services.mailpit-smtp`) |
| `email.smtp.username` / `email.smtp.password` | Login, if the server needs one (providers do) | Empty: Mailpit has none |
| `email.smtp.security` | `starttls` (port 587), `tls` (port 465) or `none` (Mailpit only: with a login, refused off this machine). Required with a server | `none` |
| `email.from` | The sender, e.g. `My App <no-reply@example.com>`. Required with a server | `Shop <no-reply@shop.localhost>` |

- A server that doesn't answer is given up after 20 seconds, or after a minute without a word once connected: the email is retried later, and the other jobs run meanwhile.
- The backend logs which one it uses at startup (`Unobase: email = smtp (smtp.example.com:587, starttls)`), and warns outside `local` when there is none.

### Local: Mailpit

`unobase up` starts Mailpit with PostgreSQL and RustFS. The demo's backend sends to it (`localhost:10106`, `services.mailpit-smtp` in `unobase-local.yaml`: Docker maps Mailpit's SMTP there, whatever `email.smtp.port` says). Open http://localhost:10105 to read the emails and click their links.

### Production: a transactional provider

Free tiers (approximate — check current pricing):

| Provider | Free tier | Notes |
|---|---|---|
| Brevo | ~300 emails/day | Generous free tier, EU-based |
| Resend | ~3,000/month | Simple, developer-friendly |
| Amazon SES | Paid, ~$0.10 per 1,000 | Cheapest at scale, more setup |
| Postmark | Small trial | Excellent delivery, paid |

To keep emails out of spam, the sending domain needs three DNS records, given by the provider:

- **SPF** — which servers may send for the domain
- **DKIM** — a cryptographic signature on each email
- **DMARC** — what receivers should do with emails that fail the checks

Step by step, with Brevo and Cloudflare DNS: [email-provider.md](../deploy/email-provider.md).

## How it works

- SQL validates each message and enqueues a `send_email` job in the same transaction. `ub.send_email_to_user` uses `SECURITY DEFINER` to look up the recipient. To a user whose address is made up (`…placeholder.invalid`: their login gave none), it sends nothing and returns null. The job still runs as the caller.
- The email worker renders templates for system jobs that carry authentication details. It sends the resulting message over SMTP or writes the text to the local log.

## Tests

- **Unit:** the templates' settings, and a mail server that doesn't answer (`email.test.ts`).
- **Integration (Node, real PostgreSQL and Mailpit):** `framework/packages/email/test/email.it.ts`: custom templates for the authentication emails, what they leave as it was, a working verification link, SQL hook precedence, its variables and its mistakes, an email whose link has ended, text and HTML from the sender, nothing sent on rollback, `ub.send_email_to_user` as the user, the demo's project email, invalid input, retries when the server fails.
- **E2E (CI):** `projects/demo/e2e/tests/api/email.spec.ts` reads the project email from Mailpit's API (`E2E_MAILPIT_URL`); CI also checks the backend's `Unobase: email = smtp (localhost:10106, none)` line.
