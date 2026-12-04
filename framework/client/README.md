# @monobase-dev/client

TypeScript client for a [Monobase](https://github.com/klagrida/monobase) backend: auth, SQL functions (RPC), private file storage and custom endpoints. No dependencies; runs in the browser and in Node (anything with `fetch`).

> Status: early POC (0.x) — the API may change.

```bash
npm install @monobase-dev/client
```

```ts
import { createClient, MonobaseError } from '@monobase-dev/client';

const client = createClient(); // same origin, or createClient({ baseUrl: 'https://api.example.com' })

await client.auth.signup('me@example.com', 'a-long-password');
const user = await client.auth.me(); // null when not logged in

const projects = await client.rpc('list_my_projects'); // POST /rpc/list_my_projects
const file = await client.storage.upload(blob, 'notes.txt');
const stats = await client.get('/custom/project-stats');
```

- **Session:** `cookie` mode in browsers (HttpOnly cookie, no token in JS), `token` mode elsewhere (Bearer token kept in memory). Force with `createClient({ auth: 'cookie' | 'token' })`.
- **Typed functions:** `createClient<MyFunctions>()` checks function names, arguments and results at compile time.
- **Errors:** thrown as `MonobaseError` with `status`, `code` and `message`.

Full documentation: [docs/client.md](https://github.com/klagrida/monobase/blob/main/docs/client.md). License: MIT.
