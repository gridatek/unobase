# @unobase/nestjs

NestJS can run Unobase directly on Node’s HTTP server. The example uses [Nest’s Node adapter](https://docs.nestjs.com/techniques/performance#node-adapter). Install the adapter for your chosen platform along with the module and the features you use.

```bash
npm install @unobase/nestjs @unobase/core @unobase/auth @unobase/rpc @nestjs/common @nestjs/core @nestjs/platform-node reflect-metadata rxjs
```

Import `UnobaseModule.forRoot(options)` once in the root module. Nest manages startup and shutdown. Unobase middleware runs before Nest parses request bodies, and services can inject `UnobaseDb` for transactions as the current user.

Generate the backend’s `config.yaml` with `npx unobase backend-config` in your Unobase folder.

```ts
import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { auth } from '@unobase/auth';
import { CurrentUser, Roles, UnobaseDb, UnobaseModule } from '@unobase/nestjs';
import { rpc } from '@unobase/rpc';

@Injectable()
class OrdersService {
  constructor(private readonly db: UnobaseDb) {}

  list() {
    return this.db.transaction(sql => sql`SELECT * FROM fn.all_orders()`);
  }
}

@Controller('orders')
class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @Roles('admin')
  list() {
    return this.orders.list();
  }

  @Get('me')
  me(@CurrentUser() user: CurrentUser) {
    return { email: user.email };
  }
}

@Module({ controllers: [OrdersController], providers: [OrdersService] })
class OrdersModule {}

@Module({
  imports: [UnobaseModule.forRoot({ features: [auth(), rpc()] }), OrdersModule],
})
class AppModule {}

const app = await NestFactory.create(AppModule, new NodeAdapter());
app.enableShutdownHooks();
await app.listen(3000);
```

This example uses the [shop's SQL](https://github.com/gridatek/unobase/blob/main/projects/shop/unobase/db/functions/R__2_030_orders.sql). Compile with Nest's TypeScript build and decorator metadata enabled. Use an async bootstrap function if your build targets CommonJS.

- Register `forRoot` once. The module installs middleware before body parsing and uses Nest's startup and shutdown hooks. In tests, await `app.close()`.
- `@Roles('admin')` includes its guard. All listed roles are required. `@CurrentUser()` requires a session.
- An `ApiError` and a PostgreSQL error answer as in `/api/rpc`, `{error, message}` (a constraint: 409 `conflict`). Your own exception filters get them as Nest's `HttpException`, with the same status and answer. Everything else stays Nest's: its exceptions, a `ValidationPipe`'s messages, unknown paths and bugs.
- Inject `UnobaseDb` into a service for the current request. Each `transaction()` call runs as whoever is calling, carrying external roles and two-factor status. A service that calls another one inside its transaction shares it: both are kept or undone together. A route needs a login unless `publicRoutes` lists it.
- For application-level work, inject the singleton with `@Inject(UNOBASE) unobase: Unobase`. Import `UNOBASE` from this package and the `Unobase` type from `@unobase/core`. Keep system credentials and privileged queries out of request handlers.
- Unobase endpoints run in middleware ahead of Nest controllers. Nest guards and pipes apply to controller routes. Configure access to the SQL functions through Unobase.

## Choosing a NestJS HTTP adapter

Use the same module, controllers and providers on all three platforms. Choose the HTTP adapter when bootstrapping Nest.

| HTTP server | Install | Bootstrap |
| --- | --- | --- |
| Native Node HTTP | `@nestjs/platform-node` | `NestFactory.create(AppModule, new NodeAdapter())` |
| Express | `@nestjs/platform-express` | `NestFactory.create(AppModule)` |
| Fastify | `@nestjs/platform-fastify` | `NestFactory.create(AppModule, new FastifyAdapter())` |

Import `NodeAdapter` or `FastifyAdapter` from its platform package. NestJS 12 defaults to Express when the adapter argument is omitted. Pass `new NodeAdapter()` explicitly to run without Express or Fastify. Match the platform package version to your NestJS version.

See [the backend guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#nestjs) for configuration and a complete NestJS example.
