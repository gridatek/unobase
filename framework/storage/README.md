# @unobase/storage

`/storage`: files on local disk or S3, their rights in SQL. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { start } from '@unobase/core';
import { storage } from '@unobase/storage';

await start({ pieces: [storage()] });
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend. Needs Node 26 or later. Documentation: [storage](https://github.com/klagrida/unobase/blob/main/docs/storage.md).
