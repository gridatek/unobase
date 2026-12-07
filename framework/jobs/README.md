# @unobase/jobs

Background jobs and schedules of `ub_jobs`, run in SQL or by the project's handlers. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { start } from '@unobase/core';
import { jobs } from '@unobase/jobs';

await start({ pieces: [jobs()] });
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend. Needs Node 26 or later. Documentation: [jobs](https://github.com/klagrida/unobase/blob/main/docs/jobs.md).
