import {
  type ArgumentsHost,
  Catch,
  createParamDecorator,
  type DynamicModule,
  type ExecutionContext,
  type ExceptionFilter,
  Module,
  Scope,
  UseGuards,
} from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost, REQUEST } from '@nestjs/core';
import { ApiError, type BackendOptions, type CurrentUser as User, type RequestDb, type Unobase } from '@unobase/core';
import { install } from '@unobase/express';
import type { Express, Request, Response } from 'express';

/** Inject the application runtime in a singleton, or UnobaseDb for just the signed-in caller's transactions. */
export const UNOBASE = Symbol('Unobase');
export abstract class UnobaseDb implements RequestDb {
  abstract run: RequestDb['run'];
}

const runtime = Symbol('Unobase lifecycle');

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): User =>
  ctx.switchToHttp().getRequest<Request>().unobase.requireUser(),
);

/** Each listed role is required. The decorator installs its own guard, including at the controller level. */
export function Roles(role: string, ...more: string[]) {
  return UseGuards({
    canActivate(ctx: ExecutionContext) {
      const caller = ctx.switchToHttp().getRequest<Request>().unobase;
      for (const required of [role, ...more]) caller.requireRole(required);
      return true;
    },
  });
}

// Preserve Nest's exception handling for the application's own errors.
class UnobaseFilter implements ExceptionFilter<ApiError> {
  catch(error: ApiError, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(error.status)
      .json({ error: error.code, message: error.message });
  }
}
Catch(ApiError)(UnobaseFilter);

export class UnobaseModule {
  static forRoot(options: BackendOptions | Unobase = {}): DynamicModule {
    return {
      module: UnobaseModule,
      global: true,
      providers: [
        {
          provide: runtime,
          inject: [HttpAdapterHost],
          async useFactory({ httpAdapter }: HttpAdapterHost) {
            if (httpAdapter?.getType() !== 'express') throw new Error('UnobaseModule requires NestJS on Express');
            // Install during provider creation, before Nest registers its body parsers. Controllers exist at bootstrap.
            const integration = await install(httpAdapter.getInstance<Express>(), options);
            return {
              backend: integration.backend,
              onApplicationBootstrap: () => integration.start(httpAdapter.getHttpServer()),
              onModuleDestroy: integration.close,
            };
          },
        },
        {
          provide: UNOBASE,
          inject: [runtime],
          useFactory: (integration: { backend: Unobase }) => integration.backend,
        },
        {
          provide: UnobaseDb,
          scope: Scope.REQUEST,
          inject: [REQUEST],
          useFactory: (request: Request) => request.unobase.db,
        },
        { provide: APP_FILTER, useClass: UnobaseFilter },
      ],
      exports: [UNOBASE, UnobaseDb],
    };
  }
}
Module({})(UnobaseModule);
