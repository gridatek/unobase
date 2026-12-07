# @unobase/auth

Accounts and sessions (email and password, verification, password reset, roles, login providers, passkeys, two-factor), external mode and the login server, on Better Auth. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { start } from '@unobase/core';
import { auth } from '@unobase/auth';

await start({ pieces: [auth()] });
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend. Needs Node 26 or later. Documentation: [authentication](https://github.com/klagrida/unobase/blob/main/docs/authentication.md).
