# Your first table

Each user's own notes: a table, two SQL functions, and a page that knows their types. It goes on from the [quick start](../../README.md#quick-start), in your project's folder, with its database and its backend running.

See also: [database-structure.md](../database/database-structure.md) · [backend.md](backend.md) · [client.md](client.md)

## The table

```bash
cd unobase
npx unobase new migration create_notes      # makes the file: write this in it
```

```sql
-- unobase/db/migrations/V1__create_notes.sql
CREATE TABLE public.notes (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id   uuid NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    text       text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_notes ON public.notes
    USING (owner_id = ub.user_id())
    WITH CHECK (owner_id = ub.user_id());
```

- **`ub.users`** has the accounts; `ub.user_id()` is who is calling.
- **The policy** is a second lock: a function that forgets its `WHERE` still shows a user their own rows only ([whose rows](../auth/authentication.md#whose-rows)).
- **A migration runs once.** To change the table later, make a new one ([migrations.md](../database/migrations.md#when-a-migration-is-refused)).

## Its functions

A function of the schema `fn` is an endpoint, `POST /api/rpc/<name>`, for logged-in users:

```bash
npx unobase new function list_my_notes
npx unobase new function create_note
```

```sql
-- unobase/db/functions/R__2_020_list_my_notes.sql
CREATE OR REPLACE FUNCTION fn.list_my_notes()
RETURNS SETOF public.notes
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.notes WHERE owner_id = ub.user_id() ORDER BY created_at DESC
$$;
```

```sql
-- unobase/db/functions/R__2_030_create_note.sql
CREATE OR REPLACE FUNCTION fn.create_note(text text)
RETURNS public.notes
LANGUAGE sql
AS $$
    INSERT INTO public.notes (owner_id, text) VALUES (ub.user_id(), text) RETURNING *
$$;
```

```bash
npx unobase migrate
```

The backend sees them at once, in dev mode. A function's file always has its current version: change it, then migrate again.

## The page

`unobase types` writes the TypeScript types of the tables and the functions, from the database:

```bash
npx unobase types --out ../frontend/src/types.ts --name AppFunctions
cd ..
```

```ts
// frontend/src/main.ts
import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import { type AppFunctions, values } from './types';

const { backendUrl, storageUrl } = await loadConfig();
const client = createClient<AppFunctions>({ backendUrl, storageUrl, values });
const authClient = createAuthClient(client.authOptions);

const me = { email: 'me@example.com', password: 'a-long-password' };
const { error } = await authClient.signIn.email(me);
if (error) await authClient.signUp.email({ ...me, name: 'Me' });

await client.rpc('create_note', { text: 'My first note' });
for (const note of await client.rpc('list_my_notes')) {
  const line = document.createElement('p');
  line.textContent = `${note.created_at.toLocaleString()}: ${note.text}`;
  document.body.append(line);
}
```

Open the page again: your note, with its date. A wrong name or argument is now an error in your editor, and in the build:

```bash
cd frontend
npm run build
cd ..
```

After each change of the SQL: `npx unobase migrate`, then `npx unobase types`. Write `out` and `name` in `unobase.yaml` to type neither ([types.md](../database/types.md)).

## In the database

`psql` comes with the services, on your project's database. Without `-c`, it waits for what you type:

```bash
cd unobase
npx unobase compose exec postgres psql -c "SELECT text, created_at FROM notes"
```

Your first admin is made the same way ([roles](../auth/authentication.md#roles)):

```bash
npx unobase compose exec postgres psql -c "SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'me@example.com'"
cd ..
```

## Next

- **Files, events, jobs, emails:** a feature each, added to your backend's list ([features](backend.md#features)). The emails of the accounts, such as a forgotten password, need `jobs()` and `email()`; locally they are all in Mailpit, whose address `unobase up` prints.
- **Something SQL isn't made for:** a route of your own ([custom endpoints](backend.md#custom-endpoints)).
- **An admin's pages:** [admin.md](../features/admin.md).
- **Your own server:** [deployment](../deploy/README.md).
