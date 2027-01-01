# @unobase/email

Sends the emails enqueued by `ub.send_email()` in SQL, as jobs (SMTP, or the log). A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs. Needs the jobs feature.

```ts
import { createUnobase } from '@unobase/core';
import { email } from '@unobase/email';
import { jobs } from '@unobase/jobs';

const ub = await createUnobase({
  features: [jobs(), email()],
});
await ub.start();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void ub.close());
}
```

Change the [built-in emails](https://github.com/gridatek/unobase/blob/main/docs/features/email.md#built-in-emails) in `unobase.yaml`. Each field is optional. This adds HTML to the verification email while keeping the default subject and plain text.

```yaml
email:
  built-in:
    ub-verification:
      html: |
        <p>Welcome to Acme!</p>
        <a href="{{ link }}">Confirm your address</a>
```

For a separate HTML file, use `html-file: emails/verification.html` in place of `html`. For several languages, keep one template and put the texts in `emails/translations/`, [one file per locale](https://github.com/gridatek/unobase/blob/main/docs/features/translations.md). Run `npx unobase backend-config` after editing templates or HTML and `npx unobase build` after editing translations. Then restart the worker.

You can also pass these features to the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [email](https://github.com/gridatek/unobase/blob/main/docs/features/email.md).
