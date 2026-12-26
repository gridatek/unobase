# Guide: the mail server (a transactional email provider)

> A deployment guide ([deployment.md](README.md#guides)): one way, not the only one. Any provider that offers SMTP works the same; the settings are in [email.md](../features/email.md#the-mail-server).

The backend sends emails over SMTP: verification links, password resets, login codes, and the project's own (`ub.send_email`). Locally they go to Mailpit; in production they need a **transactional email provider**. Don't run your own mail server: a new server's emails land in spam, and most hosts block outgoing mail (Oracle Cloud blocks port 25).

Without a mail server set, a deployment sends no email, and the backend warns at startup: users can't confirm their address, reset a password, or log in with a code. Each email is tried again for about 2 hours and a half, then stays as a failed job. Its text never goes to the log: its links and codes log in.

This guide uses **Brevo** (a free tier of about 300 emails a day) and the domain's DNS on **Cloudflare**, as in the other guides. With another provider, only the names on its pages change.

## 1. An account and the sending domain

1. Create an account at the provider.
2. Add the domain you send from (`example.com`, for `no-reply@example.com`). The provider shows the DNS records that prove the domain is yours and keep your emails out of spam:

   | Record | Type | What it does |
   |---|---|---|
   | **SPF** | `TXT` on the domain | Which servers may send for the domain: `v=spf1 include:<the provider's> ~all` |
   | **DKIM** | `TXT` or `CNAME`, at a name the provider gives | A signature on each email, checked with this public key |
   | **DMARC** | `TXT` on `_dmarc` | What receivers do with emails that fail the checks. Start with `v=DMARC1; p=none; rua=mailto:dmarc@example.com` (report only), then `p=quarantine` once reports look clean |
   | Verification | `TXT` | Sometimes a separate code, proving you own the domain |

3. In Cloudflare: **DNS → Records → Add record**, each one as given. CNAME records set to **DNS only** (grey cloud), never proxied: receivers must see the provider's records.
4. Back at the provider, verify the domain. DNS changes take a few minutes, rarely more.

- **One SPF record per domain.** If the domain already has one (another provider, Google Workspace…), add the new `include:` to it rather than a second `TXT v=spf1`: two SPF records make both fail.
- **The sender must be on the verified domain.** `email.from: My App <no-reply@example.com>` with `example.com` verified. Another domain in the sender fails DMARC and lands in spam.
- A subdomain such as `mail.example.com` keeps the app's emails apart from the company's own, if the domain already sends mail. Its records then go on the subdomain.

## 2. The SMTP login

The provider's SMTP page (at Brevo: **SMTP & API → SMTP**) gives a host, a port, a login, and a key to create: the key is the password, shown once.

The app's settings in `unobase/unobase.yaml`, its password from the deployment ([backend-oracle-cloud.md](backend-oracle-cloud.md#4-the-files-on-the-vm), `backend.env`):

```yaml
# unobase/unobase.yaml
email:
  from: My App <no-reply@example.com>
  smtp:
    host: smtp-relay.brevo.com
    port: 587
    security: starttls                  # port 587; tls for port 465
    username: ${MYAPP_SMTP_USERNAME}    # the SMTP login, not always your account's address
    password: ${MYAPP_SMTP_PASSWORD}    # the SMTP key
```

**On your machine**, emails still go to Mailpit, which has no login: `unobase init` wrote `username:` and `password:` empty in `unobase-local.yaml`. Keep them, or every `unobase` command stops there, asking for these two variables.

- Ports **587** (`starttls`) or **465** (`tls`). Port 25 is blocked by most clouds, Oracle Cloud included. `none` is for Mailpit only: it sends the password in clear.
- The key is a secret, like the database password: in the server's `backend.env` (readable only by you), or in GitHub's secrets if a workflow writes it. Never in the repository.
- The links in emails open the backend (`backend.url`), which goes on to a page of the frontend (`frontend.url`: `https://app.example.com`), like `/reset-password` ([frontend-cloudflare.md](frontend-cloudflare.md)).

## 3. Check

1. Restart the backend. Its log at startup names the mail server:

   ```text
   Unobase: email = smtp (smtp-relay.brevo.com:587, starttls)
   ```

2. Sign up with an address of yours, or ask for a password reset: the email arrives within seconds. In your mail client, **show the original**: `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`.
3. Emails that couldn't be sent are kept as failed jobs, with the server's answer ([email.md](../features/email.md#sending-from-sql): 12 attempts over about 2 hours and a half):

   ```sql
   SELECT created_at, attempts, last_error
   FROM ub.jobs
   WHERE kind = 'send_email' AND status = 'failed'
   ORDER BY created_at DESC LIMIT 20;
   ```

## When it goes wrong

| What you see | Why, usually | What to do |
|---|---|---|
| `last_error` mentions authentication (`535`) | Wrong login or key | The SMTP login from the provider's page, a new key |
| Timeouts, `ECONNREFUSED` | The port is blocked, or the wrong one | 587 with `starttls`, or 465 with `tls`; never 25 |
| The provider refuses the sender | The domain isn't verified, or `email.from` is on another domain | Verify the domain; send from it |
| Emails arrive in spam | SPF, DKIM or DMARC fails (show the original) | Fix the record that fails; a single SPF record |
| Emails stop arriving in the day | The free tier's daily limit | A paid plan, or a provider with a higher limit. If robots used it up: a [captcha](../auth/plugins.md#what-changes-in-your-app) |
| The log at startup says `email = none (no email.smtp.host)` | `email.smtp.host` isn't set for the environment the backend runs | Check the container gets `UB_ENV=production` (`backend.env`), and that environment's `email` block |

## What Unobase doesn't do

- **Bounces and complaints** (an address that doesn't exist, a user marking an email as spam): the provider handles them and shows them on its pages. Unobase doesn't read them back.
- **Marketing emails and unsubscribe links:** Unobase sends transactional emails, one at a time. Newsletters belong in the provider's own tools.
- **Several providers, or one per environment:** one mail server per backend. Staging can use the same provider with another sender, or Mailpit.
