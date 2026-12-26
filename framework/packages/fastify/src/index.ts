/** Native Fastify integration. Install before application routes. */
import type { Unobase, UnobaseOptions } from '@unobase/core';
import * as core from '@unobase/core/internal';
import type { RouteInfo } from '@unobase/core/internal';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyInstance {
    /** The backend, which knows who is calling in each request: `app.ub.getCurrentUserOrThrow()`. */
    ub: Unobase;
  }
}

/** Register once at the root. Fastify owns listen, shutdown and application errors. */
export const unobasePlugin: FastifyPluginAsync<UnobaseOptions> = async (app, options) => {
  // `onRoute` only tells the routes added from here: one added before would be unknown to `publicRoutes`, which could
  // open it. The text for no route is the one of find-my-way, the router of Fastify: if a version changes it, every
  // backend refuses to start, and the tests say so.
  if (app.printRoutes() !== '(empty tree)') {
    throw new Error(
      `Unobase: \`await app.register(unobasePlugin, options)\` must come before the routes, with its \`await\`. Added before it:\n${app.printRoutes()}`,
    );
  }
  const list: RouteInfo[] = [];
  const backend = await core.createRuntime(options, () => list);
  try {
    app.decorate('ub', backend);
    app.addHook('onRoute', (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) {
        // The HEAD routes Fastify adds for GET ones are left out.
        if (method !== 'HEAD') list.push({ method, path: route.url });
      }
    });
    const handle = async (request: FastifyRequest, reply: FastifyReply) => {
      const handled = await core.handleNode(backend, request.raw, reply.raw, request.ip);
      if (handled.response) {
        reply.hijack();
        void core.sendResponse(reply.raw, handled.response, request.method);
        return null;
      }
      core.addHeaders(handled.headers, {
        get: (name) => reply.getHeader(name)?.toString(),
        set: (name, value) => reply.header(name, value),
        // Fastify adds a cookie to the others.
        append: (name, value) => reply.header(name, value),
      });
      return handled;
    };
    // With `done`, which runs the rest of the request: awaited by Fastify, the hook would keep who is calling to itself.
    app.addHook('onRequest', (request, reply, done) => {
      handle(request, reply).then((handled) => handled?.run(done), done);
    });
    app.addHook('onReady', async () => backend.start(app.server));
    // Streams end before Fastify waits for the requests in progress, which keep the database until it has.
    app.addHook('preClose', async () => backend.stop().catch(() => {})); // close() reports it
    app.addHook('onClose', async () => backend.close());
  } catch (error) {
    await backend.close();
    throw error;
  }
};
// Apply the hooks to the whole app, including sibling plugins.
Object.assign(unobasePlugin, { [Symbol.for('skip-override')]: true });

/**
 * `app.setErrorHandler(unobaseErrorHandler(app.ub))`: the project's errors as the framework's JSON,
 * `{error, message}`. An `ApiError` keeps its status, a PostgreSQL error is mapped as in `/api/rpc` (a constraint: 409
 * `conflict`), Fastify's own client errors (a body it can't parse, too large, a schema's) theirs, a bug is a 500
 * `internal_error`, logged by the app's logger, or in the console when it has none, its message only in dev mode.
 */
export function unobaseErrorHandler(unobase: Unobase) {
  return (error: unknown, request: FastifyRequest, reply: FastifyReply) => {
    const { log } = request;
    // `Fastify()` without a logger: one that writes nothing, and has no level.
    const logger = 'level' in log ? { error: (message: string, e: Error) => log.error(e, message), warn: (message: string) => log.warn(message) } : undefined;
    const { status, body } = core.errorJson(error, unobase.config.devMode, request, logger);
    return reply.status(status).send(body);
  };
}

/** `app.setNotFoundHandler(unobaseNotFoundHandler())`: an unknown path answers 404 `{"error": "not_found"}`. */
export function unobaseNotFoundHandler() {
  return (_request: FastifyRequest, reply: FastifyReply) => reply.status(404).send(core.NOT_FOUND_BODY);
}

export function roleGuard(role: string) {
  return async () => {
    core.hasRoleOrThrow(core.requestState('roleGuard()'), role);
  };
}
