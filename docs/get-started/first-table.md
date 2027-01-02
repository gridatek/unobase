# Your first table

Each user's own notes: a table, two SQL functions, and the pages that know their types. It goes on from the [quick start](../../README.md), in your app's folder, with its database and `npm run dev` running. With [the frontend and the backend apart](frontend-and-backend-apart.md#your-first-table), only the pages differ.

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

The server sees them at once, in development. A function's file always has its current version: change it, then migrate again.

## The pages

Generate the new database types. Keep `npm run dev` running so TanStack Router picks up the new files.

```bash
npx unobase types         # src/types.ts
cd ..
```

Create a login page. The form calls Better Auth on the same origin. Once the browser has the session cookie, a fresh request loads the notes.

```tsx
// src/routes/login.tsx
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { getClient } from '../data';

export const Route = createFileRoute('/login')({ component: Login });

function Login() {
  const [problem, setProblem] = useState('');

  async function submit(form: FormData) {
    const email = String(form.get('email'));
    const password = String(form.get('password'));
    const client = await getClient();
    try {
      if (form.get('button') === 'sign-up') {
        await client.post('/api/auth/sign-up/email', { name: email, email, password });
      } else {
        await client.post('/api/auth/sign-in/email', { email, password });
      }
      window.location.assign('/notes');
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Login failed');
    }
  }

  return (
    <form action={submit}>
      <h1>Log in</h1>
      <input name="email" type="email" aria-label="Email" autoComplete="username" required />
      <input name="password" type="password" aria-label="Password" autoComplete="current-password" required />
      <button name="button" value="sign-in">Log in</button>
      <button name="button" value="sign-up">Make an account</button>
      {problem && <p role="alert">{problem}</p>}
    </form>
  );
}
```

The notes loader redirects visitors to `/login` if the API returns 401. After adding a note, `router.invalidate()` runs the loader again.

```tsx
// src/routes/notes.tsx
import { createFileRoute, redirect, useRouter } from '@tanstack/react-router';
import { UnobaseError } from '@unobase/client';
import { useState } from 'react';
import { getClient } from '../data';

export const Route = createFileRoute('/notes')({
  loader: async ({ context }) => {
    try {
      return await context.queryClient.fetchQuery({
        queryKey: ['notes'],
        queryFn: async () => (await getClient()).rpc('list_my_notes'),
      });
    } catch (error) {
      if (error instanceof UnobaseError && error.status === 401) throw redirect({ to: '/login' });
      throw error;
    }
  },
  component: Notes,
});

function Notes() {
  const notes = Route.useLoaderData();
  const router = useRouter();
  const [problem, setProblem] = useState('');

  async function add(form: FormData) {
    setProblem('');
    try {
      await (await getClient()).rpc('create_note', { text: String(form.get('text')) });
      await router.invalidate();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not save this note');
    }
  }

  return (
    <>
      <h1>My notes</h1>
      <form action={add}>
        <input name="text" aria-label="A new note" required />
        <button>Add</button>
        {problem && <p role="alert">{problem}</p>}
      </form>
      {notes.map((note) => (
        <p key={note.id}>{note.created_at.slice(0, 10)} — {note.text}</p>
      ))}
    </>
  );
}
```

Open **http://localhost:10100/notes**, make an account and write a note. Reload the page to see the server render your saved notes. [Better Auth's client](client.md#logging-in-better-auths-client) also supports password resets, passkeys and social login.

Run `npm run typecheck` to check function names and arguments. After changing SQL, run `npx unobase migrate` and `npx unobase types` in `unobase/`.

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

- **Files, events, jobs, emails:** a feature each, added to the list in `src/api.server.ts` ([features](backend.md#features)). The emails of the accounts, such as a forgotten password, need `jobs()` and `email()`; locally they are all in Mailpit, whose address `unobase up` prints.
- **Something SQL isn't made for:** a route of your own ([custom endpoints](backend.md#custom-endpoints)).
- **An admin's pages:** [admin.md](../features/admin.md).
- **Your own server:** [deployment](../deploy/README.md).
