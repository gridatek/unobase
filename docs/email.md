# Email

> Status: built, in both backends: sending from SQL (or code) through background jobs, over SMTP; Mailpit catches everything locally. The verification and password reset emails use it ([authentication.md](authentication.md#email-verification-and-password-reset)).

See also: [jobs.md](jobs.md) · [authentication.md](authentication.md) · [configuration.md](configuration.md)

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
- **From code:** the backend's code sends the same way, by calling `ub_email.send` in its own transaction (`db.asCurrentUser(jdbc -> jdbc.sql("SELECT ub_email.send(...)")...)` in Java, ``sql`SELECT ub_email.send(...)` `` in Node). The job kind `send_email` is the framework's: don't register a handler for it.

**In the demo**, creating a project emails its owner (`ub_email.send_to_user` in the trigger of `db/functions/R__1_080_project_jobs.sql`).

## The mail server

`backend` sends over **SMTP**, the standard protocol, so any provider works and switching needs no code change. There is no mail server to run in production: small self-hosted servers land in spam, and many hosts block outgoing mail.

| Environment | Mail server | What happens to emails |
|---|---|---|
| **Local** | **Mailpit** (in Docker Compose) | Caught, and shown at http://localhost:10105: nothing is really sent |
| **Production** | A **transactional email provider** (Brevo, Resend, Amazon SES, Postmark…) | Delivered to real inboxes |
| **No server set** | — | Written to the backend's log (`Unobase: email to …`) |

| Variable | Meaning | Default |
|---|---|---|
| `UB_SMTP_HOST` | The SMTP server. Empty: emails go to the log | empty (demo: `localhost`, Mailpit) |
| `UB_SMTP_PORT` | Its port | `587` (demo: `10106`) |
| `UB_SMTP_USERNAME` / `UB_SMTP_PASSWORD` | Login, if the server needs one (providers do) | empty |
| `UB_SMTP_SECURITY` | `starttls` (port 587), `tls` (port 465) or `none` (Mailpit only) | `starttls` (demo: `none`) |
| `UB_EMAIL_FROM` | The sender, e.g. `My App <no-reply@example.com>`. Required with an SMTP server | `Unobase <no-reply@localhost>` without one |

- The backend logs which one it uses at startup (`Unobase: email = smtp (smtp.example.com:587, starttls)`), and warns outside `local` when emails only go to the log.
- Java: `unobase.email.*` in `application.yml`; a project can declare its own `Mailer` bean (e.g. for a provider's HTTP API). Node: `mailer` in `start()`'s result and in `configure`.

### Local: Mailpit

`unobase up` (or `docker compose up -d`) starts Mailpit with PostgreSQL and RustFS. The demo backends send to it by default (`localhost:10106`); in full Docker mode the backend sends to `mailpit:1025`. Open http://localhost:10105 to read the emails and click their links.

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

## How it works

- **SQL:** the `ub_email` schema (framework migration `V6__create_email.sql`) holds only functions, `ub_email.send` and `ub_email.send_to_user` (`framework/sql/functions/R__1_019_email.sql`): they check their input, then call `ub_jobs.enqueue('send_email', {to, subject, text, html})`. `send_to_user` is `SECURITY DEFINER` to read `ub_auth.users`; the job still runs as the caller.
- **Backends:** a built-in code handler for `send_email` reads the payload and sends it: `SmtpMailer` (Spring's `JavaMailSender`) or `LogMailer` in Java, `nodemailer` or the log in Node (`framework/backend-node/src/email/mailer.ts`).

## Tests

- **Unit:** the settings and the payload, in both backends (`email.test.ts`, `config.test.ts`; `EmailTest.java`, which also sends over SMTP to a mail server in the test process, GreenMail).
- **Integration (Node, real PostgreSQL and Mailpit):** `framework/backend-node/test/email.it.ts`: text and HTML from the sender, nothing sent on rollback, `send_to_user` as the user, the demo's project email, invalid input, retries when the server fails.
- **E2E (both backends, CI):** `projects/demo/e2e/tests/api/email.spec.ts` reads the project email from Mailpit's API (`E2E_MAILPIT_URL`); CI also checks the backend's `Unobase: email = smtp (mailpit:1025, none)` line.
