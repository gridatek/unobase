import {
  type ArgumentsHost,
  Catch,
  createParamDecorator,
  type DynamicModule,
  type ExecutionContext,
  type ExceptionFilter,
  Inject,
  Module,
  RequestMethod,
  Scope,
  UseGuards,
} from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost, REQUEST } from '@nestjs/core';
import type { MiddlewareBuilder } from '@nestjs/core/middleware/builder';
import {
  ApiError,
  type CurrentUser as User,
  type RequestDb,
  type Unobase,
  type UnobaseOptions,
  type UnobaseRequestContext,
} from '@unobase/core';
import { mountRuntime, nodeMiddleware, type RouteInfo } from '@unobase/core/internal';

/** Inject the application runtime in a singleton, or UnobaseDb for just the signed-in caller's transactions. */
export const UNOBASE = Symbol('Unobase');
export abstract class UnobaseDb implements RequestDb {
  abstract transaction: RequestDb['transaction'];
}

const lifecycle = Symbol('Unobase lifecycle');
const routes = Symbol('Unobase controller routes');

type NodeRequest = { unobase: UnobaseRequestContext };
type NestRequest = NodeRequest | { raw: NodeRequest };

// Nest middleware receives Node's request. Fastify wraps it for controllers and providers.
function caller(request: NestRequest): UnobaseRequestContext {
  return ('raw' in request ? request.raw : request).unobase;
}

/** One import for the parameter decorator and its TypeScript type. */
export type CurrentUser = User;
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): CurrentUser =>
  caller(ctx.switchToHttp().getRequest<NestRequest>()).requireUser(),
);

/** Each listed role is required. The decorator installs its own guard, including at the controller level. */
export function Roles(role: string, ...more: string[]) {
  return UseGuards({
    canActivate(ctx: ExecutionContext) {
      const context = caller(ctx.switchToHttp().getRequest<NestRequest>());
      for (const required of [role, ...more]) context.requireRole(required);
      return true;
    },
  });
}

// Preserve Nest's exception handling for the application's own errors.
class UnobaseFilter implements ExceptionFilter<ApiError> {
  private readonly host: HttpAdapterHost;
  constructor(host: HttpAdapterHost) {
    this.host = host;
  }

  catch(error: ApiError, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    this.host.httpAdapter.reply(response, { error: error.code, message: error.message }, error.status);
  }
}
Catch(ApiError)(UnobaseFilter);
Inject(HttpAdapterHost)(UnobaseFilter, undefined, 0);

function mount(host: HttpAdapterHost, options: UnobaseOptions, controllers: RouteInfo[]) {
  const adapter = host.httpAdapter;
  if (!adapter || !['node', 'express', 'fastify'].includes(adapter.getType())) {
    throw new Error('UnobaseModule requires a NestJS HTTP application on Node, Express or Fastify');
  }
  // Nest runs this middleware before installing body parsers.
  return mountRuntime(options, (unobase) => adapter.use(nodeMiddleware(unobase)), () => controllers);
}

export class UnobaseModule {
  private readonly controllers: RouteInfo[];

  constructor(controllers: RouteInfo[]) {
    this.controllers = controllers;
  }

  // Nest computes the actual paths, including module mounts, global prefixes and URI versions.
  configure(consumer: Pick<MiddlewareBuilder, 'getServedRoutes'>) {
    for (const { method, path } of consumer.getServedRoutes()) {
      this.controllers.push({ method: RequestMethod[method], path });
    }
  }

  static forRoot(options: UnobaseOptions = {}): DynamicModule {
    return {
      module: UnobaseModule,
      global: true,
      providers: [
        { provide: routes, useFactory: () => [] },
        {
          provide: UNOBASE,
          inject: [HttpAdapterHost, routes],
          useFactory: (host: HttpAdapterHost, controllers: RouteInfo[]) => mount(host, options, controllers),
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
          useFactory: (request: NestRequest) => caller(request).db,
        },
        { provide: APP_FILTER, useClass: UnobaseFilter },
      ],
      exports: [UNOBASE, UnobaseDb],
    };
  }
}
Inject(routes)(UnobaseModule, undefined, 0);
Module({})(UnobaseModule);
