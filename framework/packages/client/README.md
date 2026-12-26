# @unobase/client

TypeScript client for a [Unobase](https://github.com/gridatek/unobase) backend: SQL functions (RPC), files, realtime and custom endpoints. No dependencies; runs in the browser and in Node (anything with `fetch`).

> Before 1.0: the API may change between versions.

```bash
npm install @unobase/client better-auth
```

```ts
import { createClient, UnobaseError } from '@unobase/client';
import { createAuthClient } from 'better-auth/client'; // or better-auth/react, /vue, /svelte, /solid

const client = createClient(); // same origin, or createClient({ backendUrl: 'https://api.example.com' })

// Accounts and logins: Better Auth's own client, on the same session
const authClient = createAuthClient(client.authOptions);
await authClient.signUp.email({ email: 'me@example.com', password: 'a-long-password', name: 'Me' });

const projects = await client.rpc('list_my_projects'); // POST /api/rpc/list_my_projects
const file = await client.storage.upload(blob, 'notes.txt');
const stats = await client.get('/api/project-stats');
```

- **Session:** `cookie` mode in browsers (an HttpOnly cookie, which scripts can't read), `token` mode elsewhere (Bearer token kept in memory). Force with `createClient({ auth: 'cookie' | 'token' })`.
- **Typed functions:** `createClient<Database>()` checks function names, arguments and results at compile time, with the types `unobase types` writes from your database ([types.md](https://github.com/gridatek/unobase/blob/main/docs/database/types.md)).
- **Errors:** thrown as `UnobaseError` with `status`, `code` and `message`.
- **Cancelling:** every call takes a `signal`, as `fetch` does.

Full documentation: [docs/get-started/client.md](https://github.com/gridatek/unobase/blob/main/docs/get-started/client.md). License: MIT.
