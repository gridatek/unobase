# @unobase/email

Sends the emails enqueued by `ub_email.send()` in SQL, as jobs (SMTP, or the log). A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs. Needs the jobs piece.

```ts
import { start } from '@unobase/core';
import { email } from '@unobase/email';
import { jobs } from '@unobase/jobs';

await start({ pieces: [jobs(), email()] });
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend. Needs Node 26 or later. Documentation: [email](https://github.com/klagrida/unobase/blob/main/docs/email.md).
