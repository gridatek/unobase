/** Native Fastify integration. Install before application routes. */
import type { BackendOptions, UnobaseRequest, Unobase } from '@unobase/core';
import * as core from '@unobase/core/internal';
import type { RouteInfo } from '@unobase/core/internal';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyInstance {
    unobase: Unobase;
  }
  interface FastifyRequest {
    unobase: UnobaseRequest;
  }
}

/** Register once at the root. Fastify owns listen, shutdown and application errors. */
export const unobasePlugin: FastifyPluginAsync<BackendOptions> = async (app, options) => {
  // `onRoute` only tells the routes added from here: one added before would be unknown to `publicRoutes`, which could
  // open it. The text for no route is the one of find-my-way, the router of Fastify: if a version changes it, every
  // backend refuses to start, and the tests say so.
  if (app.printRoutes() !== '(empty tree)') {
    throw new Error(
      `Unobase: \`await app.register(unobasePlugin, options)\` must come before the routes, with its \`await\`. Added before it:\n${app.printRoutes()}`,
    );
  }
  const backend = await core.createUnobase(options);
  try {
    const list: RouteInfo[] = [];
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
    app.addHook('onReady', async () => backend.start({ server: app.server, routes: () => list }));
    // Stop streams before Fastify waits for open sockets.
    app.addHook('preClose', async () => backend.close());
    app.addHook('onClose', async () => backend.close());
  } catch (error) {
    await backend.close();
    throw error;
  }
};
// Apply the hooks to the whole app, including sibling plugins.
Object.assign(unobasePlugin, { [Symbol.for('skip-override')]: true });

export function roleHook(role: string) {
  return async (request: FastifyRequest) => {
    request.unobase.requireRole(role);
  };
}
