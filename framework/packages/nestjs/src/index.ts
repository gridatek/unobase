import {
  type ArgumentsHost,
  Catch,
  createParamDecorator,
  type DynamicModule,
  type ExecutionContext,
  type ExceptionFilter,
  HttpException,
  Inject,
  Module,
  type NestInterceptor,
  RequestMethod,
  UseGuards,
} from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, HttpAdapterHost } from '@nestjs/core';
import type { MiddlewareBuilder } from '@nestjs/core/middleware/builder';
import { catchError } from 'rxjs';
import {
  ApiError,
  type CurrentUser as User,
  type Unobase as Backend,
  type UnobaseOptions,
} from '@unobase/core';
import {
  errorJson,
  mountRuntime,
  nodeMiddleware,
  requestState,
  hasRoleOrThrow,
  getCurrentUserOrThrow,
  type RouteInfo,
  unavailable,
} from '@unobase/core/internal';

/**
 * The backend, in any controller or provider: `constructor(private readonly ub: Unobase) {}`. It knows who is calling in
 * each request (`this.ub.getCurrentUserOrThrow()`), so the provider can be a singleton.
 */
export abstract class Unobase {}
export interface Unobase extends Backend {}

const lifecycle = Symbol('Unobase lifecycle');
const routes = Symbol('Unobase controller routes');

/** One import for the parameter decorator and its TypeScript type. */
export type CurrentUser = User;
export const CurrentUser = createParamDecorator((): CurrentUser => getCurrentUserOrThrow(requestState('@CurrentUser()')));

/** Each listed role is required. The decorator installs its own guard, including at the controller level. */
export function Roles(role: string, ...more: string[]) {
  return UseGuards({
    canActivate(ctx: ExecutionContext) {
      try {
        for (const required of [role, ...more]) hasRoleOrThrow(requestState('@Roles()'), required);
      } catch (error) {
        throw asNests(error, false, ctx);
      }
      return true;
    },
  });
}

/** PostgreSQL's errors, by name as core knows them (`postgres` is the application's, maybe another copy of it), and those of a database that doesn't answer. */
class DatabaseError {
  static [Symbol.hasInstance](error: unknown): boolean {
    return error instanceof Error && (error.name === 'PostgresError' || unavailable(error) !== null);
  }
}

/**
 * Unobase's errors (an `ApiError`, and PostgreSQL's) as Nest's `HttpException`, with the status and the answer they have
 * in `/api/rpc`: the application's own filters know no others, and its filter for every error would make them a 500.
 */
function asNests(error: unknown, devMode: boolean, context: ExecutionContext): unknown {
  if (!(error instanceof ApiError || error instanceof DatabaseError)) return error;
  const { status, body } = errorJson(error, devMode, context.switchToHttp().getRequest());
  return new HttpException(body, status, { cause: error });
}

/** What a controller, its services and its parameters throw. A guard's errors never reach an interceptor. */
function errorsAsNests(unobase: Backend): NestInterceptor {
  return {
    intercept: (context, next) =>
      next.handle().pipe(
        catchError((error: unknown) => {
          throw asNests(error, unobase.config.devMode, context);
        }),
      ),
  };
}

/**
 * Unobase's own errors as in `/api/rpc`, `{error, message}`, where the interceptor doesn't see them: in the
 * application's guards. The application's are Nest's: its exceptions, unknown paths and bugs keep Nest's answers.
 */
class UnobaseFilter implements ExceptionFilter {
  private readonly host: HttpAdapterHost;
  private readonly unobase: Backend;
  constructor(host: HttpAdapterHost, unobase: Backend) {
    this.host = host;
    this.unobase = unobase;
  }

  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse();
    const adapter = this.host.httpAdapter;
    if (adapter.isHeadersSent(response)) return;
    const { status, body } = errorJson(error, this.unobase.config.devMode, http.getRequest());
    adapter.reply(response, body, status);
  }
}
Catch(ApiError, DatabaseError)(UnobaseFilter);
Inject(HttpAdapterHost)(UnobaseFilter, undefined, 0);
Inject(Unobase)(UnobaseFilter, undefined, 1);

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
          provide: Unobase,
          inject: [HttpAdapterHost, routes],
          useFactory: (host: HttpAdapterHost, controllers: RouteInfo[]) => mount(host, options, controllers),
        },
        {
          provide: lifecycle,
          inject: [Unobase, HttpAdapterHost],
          useFactory: (unobase: Backend, { httpAdapter }: HttpAdapterHost) => ({
            onApplicationBootstrap: () => unobase.start(httpAdapter.getHttpServer()),
            // Streams end before Nest closes the server, which waits for the requests in progress: they keep the
            // database until then. close() reports what stop() could not: thrown here, it would end Nest's shutdown.
            onModuleDestroy: () => unobase.stop().catch(() => {}),
            onApplicationShutdown: () => unobase.close(),
          }),
        },
        { provide: APP_FILTER, useClass: UnobaseFilter },
        { provide: APP_INTERCEPTOR, inject: [Unobase], useFactory: errorsAsNests },
      ],
      exports: [Unobase],
    };
  }
}
Inject(routes)(UnobaseModule, undefined, 0);
Module({})(UnobaseModule);
