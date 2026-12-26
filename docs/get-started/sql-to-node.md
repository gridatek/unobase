# Rewrite a SQL function in Node

A function at `/api/rpc/<name>` and a route of your backend are two different things. The function is SQL, called with `client.rpc`, typed from the database. The route is your TypeScript, at the address you choose, with the arguments, the answer and the types you give it.

To go from one to the other, write a new route, call it in the frontend, then remove the function. Both can live side by side, so you do it one function at a time. This page shows how, with the demo's `create_project`; [where the logic lives](../contributing/architecture.md#where-the-logic-lives-sql-to-start-code-always-possible) says why.

**Rewrite one when** it calls another service, needs an npm package, or grows past what is pleasant to write, test and debug in SQL. A function that reads or writes a few rows is fine where it is.

**Only something to do around it,** such as a call to another service? Keep the function, and call it from your route: `await ub.db.fn.create_project({ project_name })` ([guide](backend.md#your-sql-functions-ubdbfn)).

**Prefer Node from the start?** Skip SQL functions: write routes like the one below.

## Before: the SQL function

```sql
CREATE OR REPLACE FUNCTION fn.create_project(project_name text)
RETURNS public.projects
LANGUAGE sql
AS $$
    INSERT INTO public.projects (owner_id, name)
    VALUES (ub.user_id(), trim(project_name))
    RETURNING *
$$;
```

## 1. Write the route

In your backend's `main.ts`, between `await mountUnobase(app, options)` and `await ub.start()` in [the Hono example](backend.md#your-backend). [Express, Fastify and NestJS](#in-express-fastify-and-nestjs) follow.

```ts
import { ApiError } from '@unobase/core';
import { z } from 'zod';

import type { Tables } from '../../shared/types.ts'; // written by unobase types

const NewProject = z.object({ name: z.string().trim() });

app.post('/api/projects', async (c) => {
  const given = NewProject.safeParse(await c.req.json());
  if (!given.success) throw ApiError.badRequest('invalid_input', z.prettifyError(given.error));

  const [project] = await ub.db.transaction(
    (sql) => sql<Tables<'projects'>[]>`
      INSERT INTO public.projects (owner_id, name)
      VALUES (ub.user_id(), ${given.data.name})
      RETURNING *`,
  );
  return c.json(project, 201);
});
```

- **Its address is yours,** outside the framework's paths. `/api/rpc` is for the SQL functions: a route written there stops the backend at startup, with its name.
- **It needs a login, like the function:** without one, the call gets a 401 before your code runs, and `ub.getCurrentUserOrThrow()` gives the user. For visitors, list the path in [publicRoutes](backend.md#your-routes-publicroutes): `db.transaction` runs as whoever calls, and a visitor's `ub.user_id()` is `NULL`, as in SQL.
- **Check its arguments:** PostgreSQL did it for the SQL function, nothing does for a route. The type in `c.req.json<…>()` only helps your editor. The example uses [zod](https://zod.dev) (`npm install zod`); any library works.
- **Keep the filter:** `ub.user_id()` works inside `ub.db.transaction`, and every query keeps its `WHERE owner_id = ub.user_id()` ([whose rows](../auth/authentication.md#whose-rows)).
- **Errors:** with your adapter's error handler in place (`app.onError(unobaseErrorHandler(ub))` in Hono), an `ApiError` and the database's errors are the same JSON as at `/api/rpc`: a refused constraint is a 400 or a 409 with its name.
- **The values** a query gives, dates and numbers, are the ones the API's JSON has ([values](../database/types.md#values-in-javascript)).

### In Express, Fastify and NestJS

The query is the same, and so is `NewProject` in Express and NestJS. In Express, after `app.use(express.json())`:

```ts
app.post('/api/projects', async (req, res) => {
  const given = NewProject.safeParse(req.body);
  if (!given.success) throw ApiError.badRequest('invalid_input', z.prettifyError(given.error));
  const [project] = await ub.db.transaction((sql) => sql`…`);
  res.status(201).json(project);
});
```

In Fastify, a JSON schema on the route checks them, with nothing to install. Its 400 has the code `bad_request`, and Fastify converts what it can: a `5` sent for a text is `'5'`.

```ts
const body = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };

app.post<{ Body: { name: string } }>('/api/projects', { schema: { body } }, async (request, reply) => {
  const { name } = request.body;
  const [project] = await app.ub.db.transaction((sql) => sql`…`);
  return reply.code(201).send(project);
});
```

In NestJS:

```ts
@Controller('api/projects')
export class ProjectsController {
  constructor(private readonly ub: Unobase) {}

  @Post()
  async create(@Body() body: unknown) {
    const given = NewProject.safeParse(body);
    if (!given.success) throw ApiError.badRequest('invalid_input', z.prettifyError(given.error));
    const [project] = await this.ub.db.transaction((sql) => sql`…`);
    return project;
  }
}
```

**A text or a `null` as the answer** isn't sent as JSON by NestJS, nor a text by Fastify, and the client can't read it. Answer an object, or send the JSON yourself: `return JSON.stringify(text)` with `@Header('Content-Type', 'application/json')` in NestJS, `reply.type('application/json').send(JSON.stringify(text))` in Fastify.

## 2. Call it in the frontend

```ts
// Before: the SQL function, typed from the database.
const project = await client.rpc('create_project', { project_name: 'Website' });

// After: your route, with the type of its answer.
const project = await client.post<Tables<'projects'>>('/api/projects', { name: 'Website' });
```

An answer that isn't a table's row has a type of your own, in a file the backend and the frontend share ([your own routes](client.md#your-own-routes)).

## 3. Remove the SQL function

Once nothing calls it anymore: a page opened before your deployment, or a mobile app not updated yet, still does. Delete the function's file, and drop it in a migration ([removing a function](../database/database-structure.md#removing-a-function)):

```sql
DROP FUNCTION IF EXISTS fn.create_project(text);
```

Then run `unobase types`: `client.rpc` and `ub.db.fn` no longer know the name, and your type check finds a call you forgot.

## What becomes what

| In the SQL function | In Node |
|---|---|
| A login needed (the default) | The same; `const user = ub.getCurrentUserOrThrow()` gives the user |
| `@public` | `publicRoutes: ['/api/projects']`; `ub.getCurrentUser()` is the user, or null for a visitor |
| `ub.user_id()` | `user.id` in code, `ub.user_id()` in the queries of `ub.db.transaction` |
| `ub.is_authenticated()`, `ub.is_anonymous()` | `ub.isAuthenticated()`, `ub.isAnonymous()` |
| `PERFORM ub.has_role_or_throw('admin')` | `ub.hasRoleOrThrow('admin')` |
| `ub.has_role('admin')`, in a condition | `ub.hasRole('admin')` |
| `RAISE EXCEPTION 'Sold out'` | `throw ApiError.badRequest('function_error', 'Sold out')` |
| … `USING ERRCODE = 'P0002'` (404) | `throw ApiError.notFound('No such order')` |
| … `USING ERRCODE = 'SH001'` (your own) | `throw ApiError.badRequest('SH001', 'Out of stock')` |
| The arguments' types | Your route's own check (step 1) |
| An argument's `DEFAULT` | `z.number().default(1)`, or `const { quantity = 1 } = …` |
| A list in a query string | `?ids=1&ids=2`; an empty one is `?ids=`: your route reads `''` and makes `[]` of it |
| `@method get` | `app.get('/api/projects', …)`, arguments from `c.req.query()`. It must only read: nothing checks it for you |
| `@max-body-size-kb 10240` | Your framework's limit ([one route with a larger body](backend.md#request-handling)) |
| At most `backend.function-timeout-seconds` | The same, for each query of `ub.db.transaction`. A `GET` is stopped when its caller leaves, a `POST` goes on ([why](backend.md#how-long-a-function-may-run)) |
| One call, one transaction | One `ub.db.transaction(…)`, one transaction: keep what belongs together in the same one |
| `ub.two_factor()` | `ub.twoFactor()` |
| `ub.send_email(…)`, `ub.enqueue_job(…)`, `ub.publish(…)`, `ub.broadcast(…)`… | `ub.sendEmail(…)`, `ub.enqueueJob(…)`, `ub.publish(…)`, `ub.broadcast(…)`… ([below](#events-jobs-and-emails)) |
| `ub.job_<kind>(payload)` | A handler: `jobs({ handlers: { <kind>: async (job, ub) => … } })` ([jobs](../features/jobs.md)) |
| `ub.realtime_authorize(channel)` | `realtime({ authorize: async (channel, ub) => … })` ([channels](../features/realtime.md#channels)) |
| `ub.realtime_presence_state(channel, state)` | `realtime({ presenceState: (channel, state, ub) => … })` ([who is there](../features/realtime.md#who-is-there)) |
| `SECURITY DEFINER`, for everyone's rows | `ub.db.asSystem(…)`, after `hasRoleOrThrow` ([below](#everyones-rows)), never inside `ub.db.transaction` |

## Events, jobs and emails

The same functions, in the same transaction as the change. They are sent only if everything succeeded: throwing undoes them with the rest.

```ts
const user = ub.getCurrentUserOrThrow();
await ub.db.transaction(async (sql) => {
  const [order] = await sql`
    INSERT INTO public.orders (user_id, product_id) VALUES (${user.id}, ${productId}) RETURNING id`;
  await ub.enqueueJob('prepare_order', { id: order!.id });
  await ub.notifyUser(user.id, 'order_placed', { id: order!.id });
  await ub.sendEmailToUser(user.id, 'Your order', 'Thank you!');
});
```

**Call another service outside the transaction**, before or after it, or from a job: a slow answer would keep a database connection and its locks waiting.

The table's triggers keep running whichever side writes the row.

## Everyone's rows

An admin function that reads every user's rows is `SECURITY DEFINER` in SQL. In Node it is `ub.db.asSystem`, after checking the role:

```ts
app.get('/api/project-count', async (c) => {
  ub.hasRoleOrThrow('admin'); // asSystem has no user: this line is the only check
  const [row] = await ub.db.asSystem((sql) => sql`SELECT count(*)::int AS projects FROM public.projects`);
  return c.json(row!.projects);
});
```

**On a table with a policy, this finds no row, without an error:** the policy applies to the backend's own work too, and no user is logged in there. Let it read, in a migration: outside a request, there is neither a user nor a visitor.

```sql
CREATE POLICY backend_reads ON public.projects FOR SELECT USING (NOT ub.is_authenticated() AND NOT ub.is_anonymous());
```

## Authentication emails

Move one email at a time to [templates in `unobase.yaml`](../features/email.md#authentication-email-templates). When the worker has the template, have `ub.auth_email` return no row for that kind.

The routes of this page are tested: `framework/packages/core/test/sql-to-node.it.ts` (Hono) and `framework/packages/nestjs/test/native.it.ts` (the others).
