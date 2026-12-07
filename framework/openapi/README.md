# @unobase/openapi

The API's OpenAPI document (`/openapi.json`, `/docs` in dev mode), built from the exposed SQL functions and the project's own spec, and the TypeScript types for the client (`unobase api-types`). A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs. Needs the rpc piece.

```ts
import { start } from '@unobase/core';
import { openapi } from '@unobase/openapi';
import { rpc } from '@unobase/rpc';

await start({ pieces: [rpc(), openapi()] });
```

Needs Node 26 or later. Documentation: [OpenAPI](https://github.com/klagrida/unobase/blob/main/docs/openapi.md).
