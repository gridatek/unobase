# @unobase/nestjs

Add Unobase to a NestJS application using the Express platform. Install `@unobase/nestjs` and the feature packages you use, then generate the backend's `config.yaml` with `npx unobase backend-config` in your Unobase folder.

```ts
import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { auth } from '@unobase/auth';
import type { CurrentUser as User } from '@unobase/core';
import { CurrentUser, Roles, UnobaseDb, UnobaseModule } from '@unobase/nestjs';
import { rpc } from '@unobase/rpc';

@Injectable()
class OrdersService {
  constructor(private readonly db: UnobaseDb) {}

  list() {
    return this.db.run(sql => sql`SELECT * FROM public.all_orders()`);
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
  me(@CurrentUser() user: User) {
    return { email: user.email };
  }
}

@Module({ controllers: [OrdersController], providers: [OrdersService] })
class OrdersModule {}

@Module({
  imports: [UnobaseModule.forRoot({ features: [auth(), rpc()] }), OrdersModule],
})
class AppModule {}

const app = await NestFactory.create(AppModule);
app.enableShutdownHooks();
await app.listen(3000);
```

This example uses the [shop's SQL](https://github.com/gridatek/unobase/blob/main/projects/shop/unobase/db/functions/R__2_030_orders.sql). Compile with Nest's TypeScript build and decorator metadata enabled. Use an async bootstrap function if your build targets CommonJS.

- Register `forRoot` once. The module installs middleware before body parsing and uses Nest's startup and shutdown hooks. In tests, await `app.close()`.
- `@Roles('admin')` includes its guard. All listed roles are required. `@CurrentUser()` requires a session.
- Inject `UnobaseDb` into a service for the current request. Each `run` opens a transaction as the signed-in user, carrying external roles and two-factor status. Anonymous calls fail with 401.
- For application-level work, inject the singleton with `@Inject(UNOBASE) backend: Unobase`. Import `UNOBASE` from this package and the `Unobase` type from `@unobase/core`. Keep system credentials and privileged queries out of request handlers.
- Unobase endpoints run in Express middleware ahead of Nest controllers. Nest guards and pipes apply to controller routes. Configure access to the SQL functions through Unobase.

See [the backend guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#nestjs) for configuration and the Express middleware alternative.
