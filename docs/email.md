# Email

> Status: design draft, **not built yet: next on the list**, then email verification and password reset. To review before building: sending through [background jobs](jobs.md) (built since this draft), so a request never waits for the mail server.

See also: [architecture.md](architecture.md) · [backend.md](backend.md) · [authentication.md](authentication.md)

`backend` sends emails (e.g. email verification, password reset — see [authentication.md](authentication.md)).

## Decisions

- **`backend` sends email over SMTP**, the standard email protocol. The mail server is a config setting (host, port, username, password), so any provider works and switching needs no code change.
- **No self-hosted mail server in production:** small self-hosted servers land in spam, many VPS providers block outgoing port 25, and they need constant maintenance.

| Environment | Mail server | What happens to emails |
|---|---|---|
| **Local** | **Mailpit** | Caught locally, viewable in a web page — nothing is really sent |
| **Production** | **Transactional email provider** (Brevo, Resend, Amazon SES, Postmark…) | Delivered to real inboxes |

```text
Local:       backend  →  SMTP  →  Mailpit (catches, shows in browser)
Production:  backend  →  SMTP  →  provider (delivers to real inboxes)
```

## Local: Mailpit

- Small local program (single binary or one Docker container).
- Catches every email `backend` sends.
- Web page at `http://localhost:10105` (the project's port block, see [configuration.md](configuration.md#ports)) to read emails and click their links (e.g. verification links).

**Fallback:** if no mail server is configured in local mode, `backend` prints emails to the console instead.

## Production: transactional provider

Free tiers (approximate — check current pricing):

| Provider | Free tier | Notes |
|---|---|---|
| Brevo | ~300 emails/day | Generous free tier, EU-based |
| Resend | ~3,000/month | Simple, developer-friendly |
| Amazon SES | Paid, ~$0.10 per 1,000 | Cheapest at scale, more setup |
| Postmark | Small trial | Excellent delivery, paid |

### Domain setup

To keep emails out of spam, the sending domain needs three DNS records, provided by the email provider:

- **SPF** — which servers may send for the domain
- **DKIM** — cryptographic signature on each email
- **DMARC** — what receivers should do with emails that fail the checks
