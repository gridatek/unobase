# @unobase/admin

The admin API for the admin frontend: dev mode only, from this machine only. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { start } from '@unobase/core';
import { admin } from '@unobase/admin';

await start({ pieces: [admin()] });
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend. Needs Node 26 or later. Documentation: [the admin](https://github.com/klagrida/unobase/blob/main/docs/admin.md).
