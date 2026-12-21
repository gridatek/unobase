# @unobase/email

Sends the emails enqueued by `ub_email.send()` in SQL, as jobs (SMTP, or the log). A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs. Needs the jobs feature.

```ts
import { createUnobase } from '@unobase/core';
import { email } from '@unobase/email';
import { jobs } from '@unobase/jobs';

const unobase = await createUnobase({
  features: [jobs(), email()],
});
await unobase.start();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void unobase.close());
}
```

Set [authentication email templates](https://github.com/gridatek/unobase/blob/main/docs/features/email.md#authentication-email-templates) in `unobase.yaml`. Each field is optional. This adds HTML to the verification email while keeping the default subject and plain text.

```yaml
email:
  templates:
    verification:
      html: |
        <p>Welcome to Acme!</p>
        <a href="{{ link }}">Confirm your address</a>
```

For a separate HTML file, use `html-file: emails/verification.html` in place of `html`. Run `npx unobase backend-config` after edits and restart the worker. Run `npx unobase migrate` when upgrading an existing database.

You can also pass these features to the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [email](https://github.com/gridatek/unobase/blob/main/docs/features/email.md).
