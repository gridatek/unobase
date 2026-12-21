# Changelog

## 0.12.0 (unreleased)

### Breaking changes for backend applications

Upgrade the `@unobase/*` packages together. Each framework now owns its server, routing and shutdown. Pass your existing configuration and features directly to the integration. No database migration or client API change is required for this refactor.

| Application | Entry point | Startup and shutdown |
| --- | --- | --- |
| Hono | `await install(app, options)` from `@unobase/hono` | Register routes, call `await ub.start()`, then listen with Hono's Node server. Close the server and call `await ub.close()`. |
| Express | `await install(app, options)` from `@unobase/express` | Install before body parsers and routers. Call `await ub.start()` before listening. Close the server and call `await ub.close()`. |
| Fastify | `await app.register(unobasePlugin, options)` from `@unobase/fastify` | Register before routes. Fastify runs the lifecycle through `app.listen()` and `app.close()`. |
| NestJS on Express | `UnobaseModule.forRoot(options)` from `@unobase/nestjs` | Import once in the root module. Nest manages startup and shutdown. Enable shutdown hooks for process signals. |
| Standalone worker or script | `await createUnobase(options)` from `@unobase/core` | Call `await ub.start()` and `await ub.close()`. |

Remove calls to `createBackend()`, `unobase(backend)` and the Unobase adapters' `serve()`. The `handleSignals` option and the `RunningBackend`, `ServeOptions` and `NestExpressApp` types have been removed. Hono's own `serve` comes from `@hono/node-server`. For realtime in Hono or Express, create the HTTP server first and pass it to `await ub.start(server)` before listening.

Applications handle their own errors and unknown paths. Hono can use `app.onError(errorHandler(ub.backend))` for JSON errors. The NestJS module handles `ApiError` automatically. Remove the Express adapter's `errorFilter`.

### Request identity and SQL

Use `c.var.unobase` in Hono, `req.unobase` in Express and `request.unobase` in Fastify. The table calls this object `caller`.

| Removed helper or field | Replacement |
| --- | --- |
| `stateOf(req)` | `caller` |
| `userOf(req)` | `caller.user` |
| `requireUser(req)` | `caller.requireUser()` |
| `requireRole(req, role)` | `caller.requireRole(role)` |
| `db.asUser(user.id, work, sqlOptions(req))` in a route | `caller.db.run(work)` |
| `backend.store` and `backend.mailer` | `backend.storage` and `backend.email` |

NestJS controllers can use `@CurrentUser()` and `@Roles('admin')`. Inject `UnobaseDb` into services. The request database carries the caller's ID, roles and two-factor status into each transaction. It requires a signed-in user even on public routes. Keep `auth()` in your features for the default login requirement. Existing `publicRoutes` rules still apply.

See the [framework examples](docs/get-started/backend.md#frameworks) and [SQL migration guide](docs/get-started/sql-to-node.md).
