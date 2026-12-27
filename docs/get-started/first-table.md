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

`unobase types` writes the TypeScript types of the tables and the functions, from the database:

```bash
npx unobase types         # api/types.ts
cd ..
```

```ts
// app/routes.ts
import { index, route, type RouteConfig } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('login', 'routes/login.tsx'),
  route('notes', 'routes/notes.tsx'),
] satisfies RouteConfig;
```

**A login,** which makes accounts too:

```tsx
// app/routes/login.tsx
import { Form, redirect } from 'react-router';

import { apiContext } from '../api-context';
import type { Route } from './+types/login';

/** What the form sends goes to Better Auth's endpoints. Their cookie goes back with the answer. */
export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const [email, password] = [String(form.get('email')), String(form.get('password'))];
  const client = context.get(apiContext);
  try {
    if (form.get('button') === 'sign-up') await client.post('/api/auth/sign-up/email', { name: email, email, password });
    else await client.post('/api/auth/sign-in/email', { email, password });
  } catch (error) {
    return (error as Error).message;
  }
  throw redirect('/notes');
}

export default function Login({ actionData: problem }: Route.ComponentProps) {
  return (
    <Form method="post">
      <h1>Log in</h1>
      <input name="email" type="email" aria-label="Email" autoComplete="username" required />
      <input name="password" type="password" aria-label="Password" autoComplete="current-password" required />
      <button name="button" value="sign-in">
        Log in
      </button>
      <button name="button" value="sign-up">
        Make an account
      </button>
      {problem && <p role="alert">{problem}</p>}
    </Form>
  );
}
```

**The notes.** A visitor is sent to the login:

```tsx
// app/routes/notes.tsx
import { UnobaseError } from '@unobase/client';
import { Form, redirect } from 'react-router';

import { apiContext } from '../api-context';
import type { Route } from './+types/notes';

export async function loader({ context }: Route.LoaderArgs) {
  try {
    return await context.get(apiContext).rpc('list_my_notes');
  } catch (error) {
    if (error instanceof UnobaseError && error.status === 401) throw redirect('/login');
    throw error;
  }
}

/** What the form sends. The page then reads the notes again. */
export async function action({ request, context }: Route.ActionArgs) {
  const text = String((await request.formData()).get('text'));
  await context.get(apiContext).rpc('create_note', { text });
}

export default function Notes({ loaderData: notes }: Route.ComponentProps) {
  return (
    <>
      <h1>My notes</h1>
      <Form method="post">
        <input name="text" aria-label="A new note" required />
        <button>Add</button>
      </Form>
      {notes.map((note) => (
        <p key={note.id}>
          {note.created_at.slice(0, 10)}: {note.text}
        </p>
      ))}
    </>
  );
}
```

Open **http://localhost:10100/notes**: make an account, then write a note. The server does it all, so the pages work before their JavaScript has loaded.

- **From the browser,** `createClient().rpc('list_my_notes')` calls the same functions, with the session's cookie ([client.md](client.md)).
- **Better Auth's own client** has the rest of the accounts: a forgotten password, passkeys, Google ([client.md](client.md#logging-in-better-auths-client)). [`projects/blog-react`](../../projects/blog-react) shows it in an app like this one.

A wrong name or argument is an error in your editor, and here:

```bash
npm run typecheck
```

After each change of the SQL: `npx unobase migrate`, then `npx unobase types`.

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

- **Files, events, jobs, emails:** a feature each, added to the list in `api/index.ts` ([features](backend.md#features)). The emails of the accounts, such as a forgotten password, need `jobs()` and `email()`; locally they are all in Mailpit, whose address `unobase up` prints.
- **Something SQL isn't made for:** a route of your own ([custom endpoints](backend.md#custom-endpoints)).
- **An admin's pages:** [admin.md](../features/admin.md).
- **Your own server:** [deployment](../deploy/README.md).
