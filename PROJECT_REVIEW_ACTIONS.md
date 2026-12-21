# Unobase review action plan

These are proposals for the six concerns and the 1.0 goals in [the project review](PROJECT_REVIEW.md). The examples labeled “proposed” describe future behavior. Unobase 0.11.0 still behaves as documented below.

## 1. Should `auth()` be mandatory?

**Require `auth()` for the default `rpc()` configuration. Keep it optional for the rest of the backend.** A service that only runs jobs has no reason to configure user accounts. A public catalog should be able to expose a few SQL functions without installing a login system.

### What happens today

The [RPC README](framework/packages/rpc/README.md) promises a 401 for a function without `@public`, then shows `features: [rpc()]`. In that configuration, [the RPC feature](framework/packages/rpc/src/feature.ts) skips the login check because there is no session provider. An anonymous request can reach an unmarked function. PostgreSQL still applies the permissions and row policies of the `anon` role.

**First fix the example** by importing `auth` and using `[auth(), rpc()]`. Document the current behavior for anyone already running RPC alone.

### Proposed behavior

| Backend features | Startup | Visitor calls an `@public` function | Visitor calls an unmarked function |
|---|---|---|---|
| `[auth(), rpc()]` | Starts | Runs as `anon` | 401 |
| `[rpc()]` | Fails with setup instructions | No server | No server |
| `[rpc({ publicOnly: true })]` | Starts | Runs as `anon` | 404 |
| `[jobs()]` | Starts without auth | No RPC route | No RPC route |

With normal RPC, signed-in users retain their existing access. External login through `auth()` qualifies too. In public-only mode, unmarked SQL functions stay out of the registry and the served OpenAPI document, even if a session provider is present. Adding a new SQL function then requires an explicit `@public` decision before visitors can call it.

Use the [existing feature dependency check](framework/packages/core/src/backend.ts) for ordinary RPC. Explain both valid configurations in the startup error. Keep custom application routes separate. Without `auth()`, they still need their own access checks, including routes that replace SQL functions.

### Rollout and tests

- [ ] Announce the startup change as breaking. Give existing RPC-only users a migration example for each mode.
- [ ] For public-only apps, review the comments stored in PostgreSQL before switching. [Removing a comment from a SQL file can leave `@public` in the database](docs/get-started/backend.md#who-may-call-public).
- [ ] Extend the [feature tests](framework/packages/core/test/features.it.ts) and [new-project CI job](.github/workflows/ci.yml) to cover the table above, signed-in calls, refused bearer tokens, custom routes and OpenAPI output.
- [ ] Give the database-driven `unobase types` command a matching public-only filter. Check its generated RPC names against the running example.

## 2. Shorten the first successful API call

Keep `unobase init` for existing repositories. Let new projects choose Hono, Express, Fastify or NestJS. Use Hono as the default. Each starter should include authentication, a SQL function, a typed client and one route written in the chosen framework.

### Proposed starter commands

```sh
npm create unobase@latest my-app
cd my-app
npm run dev
```

- [ ] Have the starter generate configuration, migrate the local database and show a working call. Let the developer edit the SQL and see the result change.
- [ ] Run those exact commands against packaged releases in CI. Ask first-time users to try them and measure time to the first successful call, including downloads. Aim for five minutes on a machine with the prerequisites installed.

## 3. Let developers extend the backend in their own framework

**A developer adding orders, billing or notifications should follow their framework's conventions.** Unobase supplies the session, database access and reusable features. The application owns its routes, validation, services and dependency injection. An orders feature can use SQL, TypeScript or both without changing Unobase core.

### What works today

The [existing adapters](docs/get-started/backend.md#frameworks) expose `requireUser`, `requireRole` and `sqlOptions` to application routes. [NestJS on Express](docs/get-started/backend.md#nestjs) already supports ordinary controllers and services through `@unobase/express`. The extra work today is passing the request's identity and SQL options through application code.

### Proposed integrations

| Framework | How the app adds orders | What Unobase should provide |
|---|---|---|
| [Hono](framework/packages/hono/src/index.ts) | Mount a sub-app with `app.route('/orders', orders)` | A typed `c.var.unobase` with role checks and database access for the current request |
| [Express](framework/packages/express/src/index.ts) | Mount an `express.Router()` and compose middleware | A typed `req.unobase` and reusable role middleware for routes or routers |
| [Fastify](framework/packages/fastify/src/index.ts) | Register an orders plugin with a route prefix and JSON schemas | A request decorator for `request.unobase` and a role check usable in `preHandler` |
| [NestJS](framework/packages/express/test/nestjs.it.ts) | Import `OrdersModule` with a controller and injectable service | An optional `@unobase/nestjs` package with `UnobaseModule.forRoot()`, `@CurrentUser()`, `@Roles()`, a guard and an injectable database provider |

### Proposed example — an admin lists orders

After the starter's first successful call, offer the same `GET /orders` tutorial for each framework. Use the shop schema and local test accounts with and without the admin role. The following sketches assume the adapter is installed and the app has an orders service. Its `list` method uses the supplied database to run the [shop's `public.all_orders()` function](projects/shop/unobase/db/functions/R__2_030_orders.sql) as the caller.

**Hono** keeps the check and database access on the context.

```ts
const orders = new Hono();
orders.get('/', async (c) => {
  c.var.unobase.requireRole('admin');
  return c.json(await ordersService.list(c.var.unobase.db));
});
app.route('/orders', orders);
```

**Express** applies middleware to a router.

```ts
const orders = express.Router();
orders.get('/', roleMiddleware('admin'), async (req, res) => {
  res.json(await ordersService.list(req.unobase.db));
});
app.use('/orders', orders);
```

**Fastify** keeps the hook inside the orders plugin.

```ts
await app.register(async (orders) => {
  orders.get('/', { preHandler: roleHook('admin') }, async (request) => {
    return ordersService.list(request.unobase.db);
  });
}, { prefix: '/orders' });
```

**NestJS** registers Unobase once. The orders module uses Nest's own dependency injection. The controller declares access and the service receives the database for the current request.

```ts
@Module({
  imports: [
    UnobaseModule.forRoot({ features: [auth(), rpc()] }),
    OrdersModule,
  ],
})
export class AppModule {}

@Injectable()
export class OrdersService {
  constructor(private readonly db: UnobaseDb) {}

  list() {
    return this.db.run((sql) => sql`SELECT * FROM public.all_orders()`);
  }
}

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @Roles('admin')
  list() {
    return this.orders.list();
  }
}
```

Register the guard with `UnobaseModule` so `@Roles()` always enforces the declared roles. Use `@CurrentUser()` when a controller needs the user directly. Start with NestJS on Express and keep the existing middleware integration available.

### What all four integrations must preserve

- [ ] Implement the request database helper once using `db.asUser(user.id, work, sqlOptions(state))`. Preserve external roles and two-factor status. A missing user on a protected operation must produce a 401. Keep system-level database access separate.
- [ ] Run the same tests on all four frameworks. A visitor gets 401, a signed-in non-admin gets 403, and an admin gets the orders. Send concurrent requests as different users and verify their SQL identities stay separate.
- [ ] Test nested routers, plugin prefixes, custom validation, error handling and graceful shutdown. Verify the app can replace a SQL endpoint with a native route while keeping the same client call and access rules.
- [ ] Keep existing adapter helpers working. Installing one adapter should never require a different framework's application dependencies, apart from NestJS's underlying HTTP platform.

### Keep the scope maintainable

- [ ] Before adding another feature or adapter, list the supported combinations and link each to a working example and a CI job. Record gaps explicitly.
- [ ] Use the [company applications](docs/contributing/limits.md) to prioritize recurring problems. Keep one-off integrations in application code until a second project needs the same behavior.

## 4. Reduce setup barriers

- [ ] Separate the Node 26 runtime requirement from the Docker requirement for the bundled local stack. Explain which steps use each tool.
- [ ] Test a second quick start against an existing PostgreSQL database using the [downloadable Flyway runner](docs/database/migrations.md#two-runners). Verify permissions, migrations and a typed call on a machine without Docker before advertising that path.

## 5. Make SQL annotations easier to verify

- [ ] Show changes to public access, HTTP methods and body limits in CI by comparing the API before and after a migration. Include a test that removes `@public` from an existing database.
- [ ] Keep [`unobase types --check`](docs/database/types.md) for stale generated files. Add example calls that check actual results against `@not-null` and `@schema` promises. A generated type alone cannot verify the values returned by SQL.

## 6. Give developers a reason to adopt Unobase

Lead with **the PostgreSQL-first backend framework for Node.js**. Show the [shop's order function](projects/shop/unobase/db/functions/R__2_030_orders.sql) beside its typed client call. Explain what happens if the transaction rolls back. The order and its confirmation email job disappear together.

- [ ] Put that example on the home page and link to a runnable project. Show how to add a custom Node route alongside it.
- [ ] Ask developers to explain when they would choose Unobase after reading the example. Use their answers to improve the introduction.

## Before 1.0

- [ ] **Public APIs** — Identify stable package exports, CLI commands, configuration keys and SQL helpers. Test them from a standalone consumer.
- [ ] **Upgrades** — Publish supported versions and a deprecation policy. Rehearse an upgrade with existing data, including the RPC change above.
- [ ] **Security** — Arrange an independent review of session handling, RPC access, database roles, storage and admin routes. Turn findings into regression tests.
- [ ] **Performance** — Publish reproducible measurements of RPC latency and throughput, peak database connections and job processing under load. Include the hardware, data volume and concurrency.
- [ ] **Production use** — Run one app with real users through a deployment, upgrade and restore exercise. Document what required manual intervention.
