# @unobase/realtime

Events over SSE and live channels over WebSocket, published from SQL. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { start } from '@unobase/core';
import { realtime } from '@unobase/realtime';

await start({ pieces: [realtime()] });
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend. Needs Node 26 or later. Documentation: [realtime](https://github.com/klagrida/unobase/blob/main/docs/realtime.md).
