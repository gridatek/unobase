# Move a SQL function to Node

Any function at `/api/rpc/<name>` can become TypeScript in your backend, on the same address: the frontend doesn't change, and you move one function at a time. [Where the logic lives](../contributing/architecture.md#where-the-logic-lives-sql-to-start-code-always-possible) says why; this page says how, with the demo's `create_project`.

**Move one when** it calls another service, needs an npm package, or grows past what is pleasant to write, test and debug in SQL. A function that reads or writes a few rows is fine where it is.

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

In your backend's `main.ts`, between `await mountUnobase(app, options)` and `await unobase.start()` in [the Hono example](backend.md#your-backend), add the route below. [Express, Fastify and NestJS](#in-express-fastify-and-nestjs) follow.

```ts
app.post('/api/rpc/create_project', async (c) => {
  const { project_name } = await c.req.json<{ project_name: string }>();

  const [row] = await c.var.unobase.db.transaction(
    (sql) => sql`
      INSERT INTO public.projects (owner_id, name)
      VALUES (ub.user_id(), ${project_name.trim()})
      RETURNING to_json(projects) AS project`,
  );
  return c.json(row!.project);
});
```

Leave your adapter's error handler in place (`app.onError(unobaseErrorHandler(unobase))` in Hono) to map database errors and `ApiError` from `@unobase/core` to the same responses as `/api/rpc`. The route replaces the SQL function, which can stay while you compare.

- **It needs a login, like the function:** without one, the call gets a 401 before your code runs, and `c.var.unobase.requireUser()` gives the user. For a public function, list the path in [publicRoutes](backend.md#your-routes-publicroutes): `db.transaction` runs as whoever calls, and a visitor's `ub.user_id()` is `NULL`, as in SQL.
- **Its arguments are checked before it runs,** once they are described (step 2): don't skip it. Without the description, nothing checks them.
- **If every argument is optional,** the call may have no body, and in Hono `c.req.json()` refuses it (a 400). Read it with `JSON.parse((await c.req.text()).trim() || '{}')`, as the demo's `hello` does. In the other frameworks, take `body ?? {}`.
- **Keep the filter:** `ub.user_id()` works inside `c.var.unobase.db.transaction`, and every query keeps its `WHERE owner_id = ub.user_id()` ([whose rows](../auth/authentication.md#whose-rows)).
- **`to_json(…)`** lets PostgreSQL write the row, so the answer is the one `/api/rpc` gave, whatever the columns' types. For texts, numbers, dates and JSON, `RETURNING *` and `c.json(row)` give the same ([values](../database/types.md#values-in-javascript)).
- **A row or none:** `return c.json(row?.project ?? null)`, and say it in step 2.
- **A `bigint` over 9007199254740991** is rounded once JavaScript has read the row. To keep it exact, never read it: `to_json(…)::text AS project`, then `return c.body(row!.project, 200, { 'Content-Type': 'application/json' })`.
- **The table's own errors stay the same:** a refused constraint is still a 400 or a 409 with its name.

### In Express, Fastify and NestJS

The query is the same. In Express, after `app.use(express.json())`:

```ts
app.post('/api/rpc/create_project', async (req, res) => {
  const { project_name } = req.body as { project_name: string };
  const [row] = await req.unobase.db.transaction((sql) => sql`…`);
  res.json(row!.project);
});
```

In Fastify:

```ts
app.post<{ Body: { project_name: string } }>('/api/rpc/create_project', async (request) => {
  const { project_name } = request.body;
  const [row] = await request.unobase.db.transaction((sql) => sql`…`);
  return row!.project;
});
```

In NestJS:

```ts
@Controller('api/rpc')
export class ProjectsController {
  constructor(private readonly db: UnobaseDb) {}

  @Post('create_project')
  @HttpCode(200) // Nest's own is 201
  async createProject(@Body() { project_name }: { project_name: string }) {
    const [row] = await this.db.transaction((sql) => sql`…`);
    return row!.project;
  }
}
```

**A text or a `null` as the result** isn't sent as JSON by NestJS, nor a text by Fastify, and the client can't read it. Send the JSON yourself: `return JSON.stringify(text)` with `@Header('Content-Type', 'application/json')` in NestJS, `reply.type('application/json').send(JSON.stringify(text))` in Fastify.

## 2. Describe it

With the `openapi` feature, add the function to your backend's `openapi.yaml`, so that its arguments are checked ([how](../database/openapi.md#arguments-checked)) and `client.rpc('create_project', …)` keeps its types:

```yaml
paths:
  /api/rpc/create_project:
    post:
      tags: [functions]              # required
      operationId: create_project    # required: the function's name
      summary: Creates a project owned by the logged-in user.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                project_name: { type: string }
              required: [project_name]
              additionalProperties: false
      responses:
        '200':
          description: The project
          content:
            application/json:
              schema: { $ref: '#/components/schemas/public.projects' }   # the table, by its SQL name: nothing to describe
        '400': { $ref: '#/components/responses/FunctionBadRequest' }
        '401': { $ref: '#/components/responses/Unauthorized' }
        '500': { $ref: '#/components/responses/InternalError' }
```

**The quickest way to get it right:** before adding the route, open `/api/openapi.json` in dev mode and copy what it says of your function, as it is. Then run `unobase types` ([types.md](../database/types.md)): the function's types say the same.

- **A table, a view, a composite type or an enum of the database** is `#/components/schemas/<schema>.<name>`. The backend refuses to start with one the database doesn't have.
- **A result that may be null** has `anyOf: [{ $ref: '#/components/schemas/public.projects' }, { type: 'null' }]` for its schema: its type is then the row or `null`.
- **A function with several methods** (`@method get, post`) moves one at a time if you like: those you don't describe stay SQL's. The main one has the function's name as `operationId`, the others `<name>.<method>`.

## 3. Compare

The calls are the same, so the tests you have for the function now test the route. Check at least: without a login (401), as another user, with a missing argument, and with a value the table refuses.

## 4. Remove the SQL function

Once the route is deployed, not before, or `/api/rpc/create_project` would answer 404 in between: delete the function's file, and drop it in a migration ([removing a function](../database/database-structure.md#removing-a-function)):

```sql
DROP FUNCTION IF EXISTS fn.create_project(text);
```

## What becomes what

| In the SQL function | In Node |
|---|---|
| A login needed (the default) | The same; `const user = c.var.unobase.requireUser()` gives the user |
| `@public` | `publicRoutes: ['/api/rpc/<name>']`; `c.var.unobase.user` is the user, or null for a visitor |
| `ub.user_id()` | `user.id` in code, `ub.user_id()` in the queries of `c.var.unobase.db.transaction` |
| `ub.is_authenticated()`, `ub.is_anonymous()` | `c.var.unobase.isAuthenticated()`, `c.var.unobase.isAnonymous()` |
| `PERFORM ub.require_role('admin')` | `c.var.unobase.requireRole('admin')` |
| `ub.has_role('admin')`, in a condition | `c.var.unobase.hasRole('admin')` |
| `RAISE EXCEPTION 'Sold out'` | `throw ApiError.badRequest('function_error', 'Sold out')` |
| … `USING ERRCODE = 'P0002'` (404) | `throw ApiError.notFound('No such order')` |
| … `USING ERRCODE = 'SH001'` (your own) | `throw ApiError.badRequest('SH001', 'Out of stock')` |
| The arguments' types | Their description in `openapi.yaml` (step 2): the same 400 for a missing one, an unknown one, or one of another JSON type |
| An argument's `DEFAULT` | `const { quantity = 1 } = …`, and not in the description's `required` |
| A list in a query string | `?ids=1&ids=2`; an empty one is `?ids=`: your route reads `''` and makes `[]` of it |
| `@method get` | `app.get('/api/rpc/<name>', …)`, arguments from `c.req.query()`. It must only read: nothing checks it for you |
| `@max-body-size-kb 10240` | `x-max-body-size-kb: 10240` in its description, and your framework's limit ([one route with a larger body](backend.md#frameworks)) |
| At most `backend.function-timeout-seconds` | The same, for each query of `c.var.unobase.db.transaction`. A `GET` is stopped when its caller leaves, a `POST` goes on ([why](backend.md#how-long-a-function-may-run)) |
| One call, one transaction | One `c.var.unobase.db.transaction(…)`, one transaction: keep what belongs together in the same one |
| `ub.job_<kind>(payload)` | A handler: `jobs({ handlers: { <kind>: async (job) => … } })` ([jobs](../features/jobs.md)) |
| `SECURITY DEFINER`, for everyone's rows | `unobase.db.asSystem(…)`, after `requireRole` ([below](#everyones-rows)), never inside `c.var.unobase.db.transaction` |

## Events, jobs and emails

Call the same SQL functions, in the same `c.var.unobase.db.transaction` as the change. They are sent only if everything succeeded: throwing undoes them with the rest.

```ts
await c.var.unobase.db.transaction(async (sql) => {
  const [order] = await sql`
    INSERT INTO public.orders (user_id, product_id) VALUES (ub.user_id(), ${productId}) RETURNING id`;
  await sql`SELECT ub.enqueue_job('prepare_order', ${sql.json({ id: order!.id })})`;
  await sql`SELECT ub.notify_user(ub.user_id(), 'order_placed', ${sql.json({ id: order!.id })})`;
  await sql`SELECT ub.send_email_to_user(ub.user_id(), 'Your order', 'Thank you!')`;
});
```

**Call another service outside the transaction**, before or after it, or from a job: a slow answer would keep a database connection and its locks waiting.

The table's triggers keep running whichever side writes the row.

## Everyone's rows

An admin function that reads every user's rows is `SECURITY DEFINER` in SQL. In Node it is `unobase.db.asSystem`, after checking the role:

```ts
app.post('/api/rpc/count_projects', async (c) => {
  c.var.unobase.requireRole('admin'); // asSystem has no user: this line is the only check
  const [row] = await unobase.db.asSystem((sql) => sql`SELECT count(*)::int AS projects FROM public.projects`);
  return c.json(row!.projects);
});
```

**On a table with a policy, this finds no row, without an error:** the policy applies to the backend's account too (`db.app-user`), and no user is logged in. Let that account read, in a migration; a user's own queries aren't concerned:

```sql
CREATE POLICY backend_reads ON public.projects FOR SELECT TO ${app_user} USING (true);
```

## Authentication emails

Move one email at a time to [templates in `unobase.yaml`](../features/email.md#authentication-email-templates). When the worker has the template, have `ub.auth_email` return no row for that kind.

## What has no Node side yet

- **Who may subscribe to a realtime channel**, and what a member shows the others: only `ub.realtime_authorize` and `ub.realtime_presence_state` ([realtime](../features/realtime.md)).

The routes of this page are tested: `framework/packages/core/test/moved-to-code.it.ts` (Hono) and `framework/packages/nestjs/test/native.it.ts` (the others) send the same calls to the SQL function and to the route.
