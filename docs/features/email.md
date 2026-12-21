# Email

> Status: built: sending from SQL (or code) through background jobs, over SMTP; Mailpit catches everything locally. The verification and password reset emails use it ([authentication.md](../auth/authentication.md#email-verification-and-password-reset)).

See also: [jobs.md](jobs.md) · [authentication.md](../auth/authentication.md) · [configuration.md](../get-started/configuration.md)

## Authentication email templates

Pass `templates` to `email()` in the process that runs your jobs. The same feature works in Hono, Express, Fastify, NestJS and a standalone worker. For example, to brand the verification email and translate the sign-in code, configure these two callbacks.

```ts
import { email, type AuthEmailTemplates } from '@unobase/email';
import { jobs } from '@unobase/jobs';

const templates = {
  verification: ({ link }) => ({
    subject: 'Welcome to Acme',
    text: `Confirm your address within 24 hours at ${link}`,
    html: `<a href="${link.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">Confirm your address</a>`,
  }),
  emailLogin: ({ code, link }) => ({
    subject: 'Votre code de connexion Acme',
    text: `Votre code est ${code}. Vous pouvez aussi ouvrir ce lien dans les 15 minutes.\n\n${link}`,
  }),
} satisfies AuthEmailTemplates;

const features = [jobs(), email({ templates })];
```

Add these features alongside your other features. If the same process handles signups, include `auth()` there too. To preview, sign up locally and open [Mailpit](http://localhost:10105).

Every callback receives `to` (the recipient) and `link` (the complete frontend URL). Keep the link intact, including its query string. The login code is a string so it keeps leading zeros.

| Template | Destination of `link` | Additional input |
| --- | --- | --- |
| `verification` | `/verify-email` | — |
| `passwordReset` | `/reset-password` | — |
| `emailLogin` | `/email-login` | `code: string` |
| `passkeyAdded` | `frontend.url` | `passkeyName: string` |
| `twoFactorEnabled` | `frontend.url` | — |
| `twoFactorDisabled` | `frontend.url` | — |
| `recoveryCodeUsed` | `frontend.url` | `codesLeft: number` |

Return a single-line `subject` (1–998 characters), a nonempty plain `text` body and optional `html`. An async callback can use your existing renderer or translation library. Escape dynamic values for their HTML context, especially user-supplied passkey names. Keep tokens and login codes out of subjects and logs.

**Upgrading an existing project?** Run `unobase migrate` to update the framework’s repeatable SQL functions. Previously queued messages keep their original content. If your [SQL hook](../auth/authentication.md#email-texts) returns a subject, its message takes precedence. Otherwise the worker uses the matching template, falling back to the built-in message for omitted templates.

Configure every email worker alike. Rendering runs on each delivery attempt, so keep callbacks free of side effects. A thrown error or invalid result fails the attempt and follows the usual [job retries](jobs.md). The admin jobs list shows the subject queued by SQL. Check Mailpit for the final rendered message.

## Sending from SQL

```sql
-- In a function or trigger: sent after the transaction commits, never if it rolls back.
PERFORM ub_email.send('ana@example.com', 'Your export is ready', 'Hello Ana, ...');
PERFORM ub_email.send('ana@example.com', 'Your export is ready', 'Hello Ana, ...', '<p>Hello <b>Ana</b>, ...</p>');

-- To a user, by id (request roles can't read ub_auth.users: this looks the address up).
PERFORM ub_email.send_to_user(project.owner_id, 'Your project is ready', 'Hello, ...');
```

| Argument | Meaning |
|---|---|
| `recipient` (`ub_email.send`) / `user_id` (`ub_email.send_to_user`) | One address, or one user |
| `subject` | One line, not empty |
| `body` | The plain text, always required: every client can read it |
| `html` | Optional: the HTML version, shown by clients that can |

- Both return the job's id and refuse invalid input (`22023`): an address that isn't one, a subject with a line break, no body, an unknown user.
- **Each email is a background job** of kind `send_email` ([jobs.md](jobs.md)): it doesn't slow the request down, it runs as whoever enqueued it, and if the mail server fails it is retried (5 s, 10 s, 20 s… up to 5 attempts), then kept as `failed` with the error.
- **At least once:** a crash just after sending, before the job is marked done, sends the email again. Rare, but don't put anything in an email that must happen only once.
- For project emails, supply the finished text and optional HTML to `ub_email.send`. You can use `format()` in SQL or your own renderer in code.
- **From code:** the backend's code sends the same way, by calling `ub_email.send` in its own transaction (``sql`SELECT ub_email.send(...)` ``). The job kind `send_email` is the framework's: don't register a handler for it.

**In the demo**, creating a project emails its owner (`ub_email.send_to_user` in the trigger of `unobase/db/functions/R__2_080_project_jobs.sql`).

## The mail server

`backend` sends over **SMTP**, the standard protocol, so any provider works and switching needs no code change. There is no mail server to run in production: small self-hosted servers land in spam, and many hosts block outgoing mail.

| Environment | Mail server | What happens to emails |
|---|---|---|
| **Local** | **Mailpit** (in Docker Compose) | Caught, and shown at http://localhost:10105: nothing is really sent |
| **Production** | A **transactional email provider** (Brevo, Resend, Amazon SES, Postmark…) | Delivered to real inboxes |
| **No server set** | — | Written to the backend's log (`Unobase: email to …`) |

**In this repository's example projects,** a real SMTP server takes Mailpit's place without changing a file: set `<PROJECT>_SMTP_HOST`, `_SMTP_PORT`, `_SMTP_USERNAME`, `_SMTP_PASSWORD`, `_SMTP_SECURITY` and `_EMAIL_FROM` (e.g. `SHOP_SMTP_HOST`) when starting the backend. Deployed, they are required (port 587 and starttls by default).

| Setting | Meaning | Default |
|---|---|---|
| `email.smtp.host` | The SMTP server. Empty: emails go to the log | empty (the examples, locally: `localhost`, Mailpit) |
| `email.smtp.port` | Its port | `587` (the examples, locally: Mailpit's, `services.mailpit-smtp`) |
| `email.smtp.username` / `email.smtp.password` | Login, if the server needs one (providers do) | empty |
| `email.smtp.security` | `starttls` (port 587), `tls` (port 465) or `none` (Mailpit only: with a login, refused off this machine) | `starttls` (the examples, locally: `none`) |
| `email.from` | The sender, e.g. `My App <no-reply@example.com>`. Required with an SMTP server | `Unobase <no-reply@localhost>` without one |

- The backend logs which one it uses at startup (`Unobase: email = smtp (smtp.example.com:587, starttls)`), and warns outside `local` when emails only go to the log.
- With Hono or Express, access the mailer through `unobase.email`.

### Local: Mailpit

`unobase up` starts Mailpit with PostgreSQL and RustFS. The demo backends send to it by default (`localhost:10106`, `services.mailpit-smtp` in `unobase-local.yaml`: Docker maps Mailpit's SMTP there, whatever `email.smtp.port` says). Open http://localhost:10105 to read the emails and click their links.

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

Step by step, with Brevo and Cloudflare DNS: [guides/email-provider.md](../deploy/email-provider.md).

## How it works

- SQL validates each message and enqueues a `send_email` job in the same transaction. `ub_email.send_to_user` uses `SECURITY DEFINER` to look up the recipient. The job still runs as the caller.
- The email worker renders templates for system jobs that carry authentication details. It sends the resulting message over SMTP or writes the text to the local log.

## Tests

- **Unit:** the settings and the payload, (`email.test.ts`, `config.test.ts`).
- **Integration (Node, real PostgreSQL and Mailpit):** `framework/packages/email/test/email.it.ts`: custom templates for all seven auth emails, a working verification link, SQL hook precedence, text and HTML from the sender, nothing sent on rollback, `send_to_user` as the user, the demo's project email, invalid input, retries when the server fails.
- **E2E (CI):** `projects/demo/e2e/tests/api/email.spec.ts` reads the project email from Mailpit's API (`E2E_MAILPIT_URL`); CI also checks the backend's `Unobase: email = smtp (mailpit:1025, none)` line.
