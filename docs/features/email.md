# Email

> Status: built: sending from SQL (or code) through background jobs, over SMTP; Mailpit catches everything locally. The verification and password reset emails use it ([authentication.md](../auth/authentication.md#email-verification-and-password-reset)).

See also: [jobs.md](jobs.md) · [authentication.md](../auth/authentication.md) · [configuration.md](../get-started/configuration.md)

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
- **No template engine:** the function or code that sends the email writes its text (`format()` in SQL).
- **From code:** the backend's code sends the same way, by calling `ub_email.send` in its own transaction (``sql`SELECT ub_email.send(...)` ``). The job kind `send_email` is the framework's: don't register a handler for it.

**In the demo**, creating a project emails its owner (`ub_email.send_to_user` in the trigger of `unobase/db/functions/R__1_080_project_jobs.sql`).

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
- The mailer is `backend.mailer` (the backend `createBackend()` gives).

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

- **SQL:** the `ub_email` schema (framework migration `V8__create_email.sql`) holds only functions, `ub_email.send` and `ub_email.send_to_user` (`framework/packages/core/sql/functions/R__1_019_email.sql`): they check their input, then call `ub_jobs.enqueue('send_email', {to, subject, text, html})`. `send_to_user` is `SECURITY DEFINER` to read `ub_auth.users`; the job still runs as the caller.
- **Backends:** a built-in code handler for `send_email` reads the payload and sends it: `nodemailer`, or the log (`framework/packages/email/src/mailer.ts`).

## Tests

- **Unit:** the settings and the payload, (`email.test.ts`, `config.test.ts`).
- **Integration (Node, real PostgreSQL and Mailpit):** `framework/packages/email/test/email.it.ts`: text and HTML from the sender, nothing sent on rollback, `send_to_user` as the user, the demo's project email, invalid input, retries when the server fails.
- **E2E (CI):** `projects/demo/e2e/tests/api/email.spec.ts` reads the project email from Mailpit's API (`E2E_MAILPIT_URL`); CI also checks the backend's `Unobase: email = smtp (mailpit:1025, none)` line.
