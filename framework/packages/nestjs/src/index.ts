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
import { ApiError, type UnobaseOptions, type CurrentUser as User, type RequestDb, type Unobase } from '@unobase/core';
import { mountUnobase } from '@unobase/express';
import type { Express, Request, Response } from 'express';

/** Inject the application runtime in a singleton, or UnobaseDb for just the signed-in caller's transactions. */
export const UNOBASE = Symbol('Unobase');
export abstract class UnobaseDb implements RequestDb {
  abstract transaction: RequestDb['transaction'];
}

const lifecycle = Symbol('Unobase lifecycle');

/** One import for the parameter decorator and its TypeScript type. */
export type CurrentUser = User;
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): CurrentUser =>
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
  static forRoot(options: UnobaseOptions = {}): DynamicModule {
    return {
      module: UnobaseModule,
      global: true,
      providers: [
        {
          provide: UNOBASE,
          inject: [HttpAdapterHost],
          async useFactory({ httpAdapter }: HttpAdapterHost) {
            if (httpAdapter?.getType() !== 'express') throw new Error('UnobaseModule requires NestJS on Express');
            // Mount before Nest registers its body parsers. Controllers exist at bootstrap.
            return mountUnobase(httpAdapter.getInstance<Express>(), options);
          },
        },
        {
          provide: lifecycle,
          inject: [UNOBASE, HttpAdapterHost],
          useFactory: (unobase: Unobase, { httpAdapter }: HttpAdapterHost) => ({
            onApplicationBootstrap: () => unobase.start(httpAdapter.getHttpServer()),
            onModuleDestroy: () => unobase.close(),
          }),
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
