/**
 * @unobase/fastify: a Unobase backend in a Fastify app (docs/get-started/backend.md, "Frameworks").
 *
 *   const backend = await createBackend({ defaults, features: [auth(), rpc()] });
 *   const app = Fastify();
 *   await app.register(unobase(backend));
 *   app.get('/custom/hello', async (request) => ({ hello: requireUser(request).email }));
 *   await serve(app, backend);
 */
import type { Server as HttpServer } from 'node:http';

import * as core from '@unobase/core/internal';
import type { BackendOptions, UnobaseRequest, AsUserOptions, CurrentUser, RunningBackend, Unobase } from '@unobase/core';
import type { RequestState, RouteInfo } from '@unobase/core/internal';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyInstance {
    unobase: Unobase;
  }
  interface FastifyRequest {
    unobase: UnobaseRequest;
  }
}
const routes = new WeakMap<Unobase, RouteInfo[]>();

/**
 * The plugin, registered first (`await app.register(unobase(backend))`), on the whole app. The framework's routes
 * (`/auth`, `/rpc`, `/storage`…) answer in an `onRequest` hook, before Fastify reads the body; for the project's
 * routes it puts who is calling on the request (`requireUser(request)`) and the CORS headers on the reply. Errors and
 * unknown paths answer the framework's JSON (`{error, message}`).
 */
export function unobase(backend: Unobase): FastifyPluginAsync {
  return pluginFor(backend, false);
}

function pluginFor(backend: Unobase, native: boolean): FastifyPluginAsync {
  const plugin: FastifyPluginAsync = async (app) => {
    // `onRoute` only tells the routes added from here: one added before would be unknown to `publicRoutes`, which could
    // open it. The text for no route is the one of find-my-way, the router of Fastify: if a version changes it, every
    // backend refuses to start, and the tests say so.
    if (app.printRoutes() !== '(empty tree)') {
      throw new Error(
        `Unobase: \`await app.register(unobase(backend))\` must come before the routes, with its \`await\`. Added before it:\n${app.printRoutes()}`,
      );
    }
    const list: RouteInfo[] = [];
    routes.set(backend, list);
    app.decorate('unobase', backend);
    app.decorateRequest('unobase');
    app.addHook('onRoute', (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) {
        // The HEAD routes Fastify adds for GET ones are left out.
        if (method !== 'HEAD') list.push({ method, path: route.url });
      }
    });
    app.addHook('onRequest', async (request, reply) => {
      const handled = await backend.handle(core.toRequest(request.raw, reply.raw), { remoteAddress: request.ip, sent: request.raw.url });
      if (handled.response) {
        reply.hijack();
        void core.sendResponse(reply.raw, handled.response, request.method);
        return;
      }
      request.unobase = core.requestContext(backend.db, handled.state);
      for (const [name, value] of handled.headers) reply.header(name, value);
    });
    if (native) {
      app.addHook('onReady', async () => backend.start({ server: app.server, routes: () => list }));
      // Stop streams before Fastify waits for open sockets.
      app.addHook('preClose', async () => backend.close());
      app.addHook('onClose', async () => backend.close());
      return;
    }
    app.setErrorHandler((error, _request, reply) => {
      const { status, body } = core.errorJson(error, backend.config.devMode);
      return reply.status(status).send(body);
    });
    app.setNotFoundHandler((_request, reply) =>
      reply.status(404).send({ error: 'not_found', message: 'Not found' } satisfies core.ErrorBody),
    );
  };
  // Like fastify-plugin: the hooks apply to the whole app, not only inside the plugin.
  (plugin as unknown as Record<symbol, boolean>)[Symbol.for('skip-override')] = true;
  return plugin;
}

/**
 * Serves the app on `backend.port`, after the project's routes, then the features start (WebSockets on the server,
 * workers).
 */
export async function serve(app: FastifyInstance, backend: Unobase): Promise<RunningBackend> {
  // The routes its plugins add, before the backend looks at them.
  await app.ready();
  return backend.serve({
    routes: () => routes.get(backend) ?? [],
    listen: async (port) => {
      // Every address, like Node's own server (Fastify's default is localhost only): IPv6 and IPv4, else IPv4.
      await app.listen({ port, host: '::' }).catch((e: unknown) => {
        if ((e as { code?: unknown }).code !== 'EAFNOSUPPORT') throw e;
        return app.listen({ port, host: '0.0.0.0' });
      });
      return app.server as HttpServer;
    },
  });
}

/** Native Fastify registration. Fastify owns listen, shutdown and application errors. */
export const unobasePlugin: FastifyPluginAsync<BackendOptions | { backend: Unobase }> = async (app, options) => {
  const backend = 'backend' in options ? options.backend : await core.createUnobase(options);
  try {
    await pluginFor(backend, true)(app, {});
  } catch (error) {
    await backend.close();
    throw error;
  }
};
Object.assign(unobasePlugin, { [Symbol.for('skip-override')]: true });

export function roleHook(role: string) {
  return async (request: FastifyRequest) => {
    requireRole(request, role);
  };
}

/** Who is calling (set by {@link unobase}). */
export function stateOf(request: FastifyRequest): RequestState {
  const state = request.unobase;
  if (!state) throw new Error('Unobase: app.register(unobase(backend)) must come before the routes');
  return state;
}

/** The logged-in user, or null. */
export function userOf(request: FastifyRequest): CurrentUser | null {
  return stateOf(request).user;
}

/** The logged-in user, or a 401 `unauthorized` error. */
export function requireUser(request: FastifyRequest): CurrentUser {
  return core.requireUser(stateOf(request));
}

/** The logged-in user if they have this role: else 401 `unauthorized` or 403 `forbidden`. */
export function requireRole(request: FastifyRequest, role: string): CurrentUser {
  return core.requireRole(stateOf(request), role);
}

/** What SQL knows of the session besides its user, for `db.asUser(user.id, …, sqlOptions(request))`. */
export function sqlOptions(request: FastifyRequest): AsUserOptions {
  return core.sqlOptions(stateOf(request));
}
