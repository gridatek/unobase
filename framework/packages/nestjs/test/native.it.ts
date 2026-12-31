/** Exercise the same project in the four native servers against one real, migrated database. */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { after, before, test } from 'node:test';

import { getRequestListener } from '@hono/node-server';
import { Body, Controller, Get, Header, HttpCode, Inject, type LoggerService, Module, Post, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import express from 'express';
import Fastify from 'fastify';
import { Hono } from 'hono';
import { z } from 'zod';

import { ApiError, type Db, type UnobaseOptions } from '@unobase/core';
import { auth } from '@unobase/auth';
import * as hono from '@unobase/hono';
import * as connect from '@unobase/express';
import { roleGuard, unobaseErrorHandler, unobasePlugin } from '@unobase/fastify';
import { rpc } from '@unobase/rpc';
import { realtime } from '@unobase/realtime';
import { type Database, startDatabase } from '@unobase/testing';
import type { Tables } from '../../../../projects/demo/shared/types.ts';
import { CurrentUser, Roles, Unobase, UnobaseModule } from '../src/index.ts';

let database: Database;
before(async () => {
  database = await startDatabase();
});
after(async () => {
  await database?.stop();
});

async function identity(db: Db) {
  const [row] = await db.transaction(
    (sql) => sql`
    SELECT ub.user_id() AS id, ub.has_role('admin') AS admin,
           ub.two_factor() AS verified, current_user AS caller`,
  );
  return row;
}

/** A request between two transactions when the shutdown starts: the second needs the database still. */
let slow: { entered: PromiseWithResolvers<void>; stopping: PromiseWithResolvers<void> };
async function twoTransactions(db: Db) {
  await identity(db);
  slow.entered.resolve();
  await slow.stopping.promise;
  await new Promise((resolve) => setTimeout(resolve, 50));
  return identity(db);
}

interface App {
  server: Server;
  close(): Promise<void>;
}

async function listen(
  server: Server,
  runtime: { start(server: Server): Promise<void>; stop(): Promise<void>; close(): Promise<void> },
): Promise<App> {
  await runtime.start(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server,
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.stop();
      await closed;
      await runtime.close();
    },
  };
}

async function startHono(options: UnobaseOptions) {
  const app = new Hono();
  const ub = await hono.mountUnobase(app, options);
  const orders = new Hono();
  orders.get('/me', async (c) => c.json(await identity(ub.db)));
  orders.get('/slow', async (c) => c.json(await twoTransactions(ub.db)));
  orders.get('/admin', hono.roleGuard('admin'), (c) => c.json(ub.getCurrentUserOrThrow().id));
  app.route('/orders', orders);
  app.post('/api/echo', async (c) => c.json(await c.req.json()));
  return listen(createServer(getRequestListener(app.fetch)), ub);
}

async function startExpress(options: UnobaseOptions) {
  const app = express();
  const ub = await connect.mountUnobase(app, options);
  app.use(express.json());
  const orders = express.Router();
  orders.get('/me', async (_req, res) => res.json(await identity(ub.db)));
  orders.get('/slow', async (_req, res) => res.json(await twoTransactions(ub.db)));
  orders.get('/admin', connect.roleGuard('admin'), (_req, res) => res.json(ub.getCurrentUserOrThrow().id));
  app.use('/orders', orders);
  app.post('/api/echo', (req, res) => res.json(req.body));
  app.use(((error, _req, res, _next) =>
    res.status(error.status).json({ message: error.message })) as express.ErrorRequestHandler);
  return listen(createServer(app), ub);
}

async function startFastify(options: UnobaseOptions) {
  const app = Fastify();
  await app.register(unobasePlugin, options);
  const { ub } = app;
  app.register(
    async (orders) => {
      orders.get('/me', () => identity(ub.db));
      orders.get('/slow', () => twoTransactions(ub.db));
      orders.get('/admin', { preHandler: roleGuard('admin') }, async () => ub.getCurrentUserOrThrow().id);
    },
    { prefix: '/orders' },
  );
  app.post('/api/echo', async (req) => req.body);
  await app.listen({ port: 0, host: '127.0.0.1' });
  return { server: app.server, close: () => app.close() };
}

// Apply decorators as functions so Node can run the test without compilation.
class OrdersService {
  readonly ub: Unobase;
  constructor(ub: Unobase) {
    this.ub = ub;
  }
  me() {
    return identity(this.ub.db);
  }
  slow() {
    return twoTransactions(this.ub.db);
  }
}
Inject(Unobase)(OrdersService, undefined, 0);
class OrdersController {
  readonly orders: OrdersService;
  constructor(orders: OrdersService) {
    this.orders = orders;
  }
  me() {
    return this.orders.me();
  }
  slow() {
    return this.orders.slow();
  }
  admin(user: CurrentUser) {
    return user.id;
  }
  echo(body: unknown) {
    return body;
  }
}
Inject(OrdersService)(OrdersController, undefined, 0);
const controller = OrdersController.prototype;
function route(name: keyof OrdersController, ...decorators: MethodDecorator[]) {
  for (const decorator of decorators) decorator(controller, name, Object.getOwnPropertyDescriptor(controller, name)!);
}
route('me', Get('orders/me'));
route('slow', Get('orders/slow'));
route('admin', Get('orders/admin'), Roles('admin'));
CurrentUser()(controller, 'admin', 0);
route('echo', Post('api/echo'));
Body()(controller, 'echo', 0);
Controller()(OrdersController);
class OrdersModule {}
Module({ controllers: [OrdersController], providers: [OrdersService] })(OrdersModule);

async function startNest(options: UnobaseOptions, platform: 'node' | 'express' | 'fastify' = 'node', { controllers = [] as Type[], prefix = '', logger = undefined as LoggerService | undefined } = {}) {
  class AppModule {}
  Module({ imports: [UnobaseModule.forRoot(options), OrdersModule], controllers })(AppModule);
  const settings = { logger: false, abortOnError: false } as const;
  const app = platform === 'express'
    ? await NestFactory.create(AppModule, settings)
    : await NestFactory.create(AppModule, platform === 'node' ? new NodeAdapter() : new FastifyAdapter(), settings);
  if (logger) app.useLogger(logger);
  if (prefix) app.setGlobalPrefix(prefix);
  await app.listen(0, '127.0.0.1');
  return { server: app.getHttpServer() as Server, close: () => app.close() };
}

for (const platform of ['node', 'express', 'fastify'] as const) {
  test(`NestJS on ${platform}: the line Nest writes for a bug has the request's number, by the application's logger`, async () => {
    let ub: Unobase;
    class Shop {
      constructor(unobase: Unobase) {
        ub = unobase;
      }
      bug(body: { product: string }) {
        throw new Error(`no price for ${body.product}`);
      }
    }
    Inject(Unobase)(Shop, undefined, 0);
    Post('shop/bug')(Shop.prototype, 'bug', Object.getOwnPropertyDescriptor(Shop.prototype, 'bug')!);
    Body()(Shop.prototype, 'bug', 0);
    Controller()(Shop);
    const lines: string[] = [];
    const logger = { log: () => {}, warn: () => {}, error: (e: unknown) => void lines.push(`${String(e)} (request ${ub.requestId()})`) };
    const app = await startNest({ settings: database.env(), features: [] }, platform, { controllers: [Shop], logger });
    try {
      const response = await fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/shop/bug`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"product":"book"}',
      });
      assert.deepEqual([response.status, await response.json()], [500, { statusCode: 500, message: 'Internal server error' }]);
      assert.deepEqual(lines, [`Error: no price for book (request ${response.headers.get('X-Request-Id')})`]);
    } finally {
      await app.close();
    }
  });
}

const apps: Record<string, (options: UnobaseOptions) => Promise<App>> = {
  Hono: startHono,
  Express: startExpress,
  Fastify: startFastify,
  'NestJS on Node': startNest,
  'NestJS on Express': (options) => startNest(options, 'express'),
  'NestJS on Fastify': (options) => startNest(options, 'fastify'),
};
for (const [name, start] of Object.entries(apps)) {
  test(name + ': native startup, request identity, roles, RPC replacement and shutdown', async () => {
    const admin = randomUUID();
    const buyer = randomUUID();
    let stopped = 0;
    slow = { entered: Promise.withResolvers(), stopping: Promise.withResolvers() };
    let last: Promise<Response> | undefined;
    const app = await start({
      settings: { ...database.env(), 'db.pool-size': '2' },
      publicRoutes: ['/api/echo'],
      features: [
        {
          name: 'test-sessions',
          setup(backend) {
            backend.sessions = {
              async session(token) {
                if (token !== buyer && token !== admin) return null;
                const roles = token === admin ? ['admin'] : [];
                return {
                  user: { id: token, email: 'test@example.com', emailVerified: true, name: '', image: null, roles, twoFactor: false },
                  twoFactor: token === admin,
                  twoFactorMissing: false,
                  tokenRoles: roles,
                  impersonatedBy: null,
                };
              },
            };
          },
          stop() {
            stopped++;
            slow.stopping.resolve();
          },
        },
        rpc(),
        realtime(),
      ],
    });
    try {
      const base = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
      const call = (path: string, token?: string) =>
        fetch(base + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
      assert.ok(app.server.listenerCount('upgrade') > 0);
      assert.equal((await call('/orders/admin')).status, 401);
      assert.equal((await call('/orders/admin', buyer)).status, 403);
      const adminReply = await call('/orders/admin', admin);
      assert.equal(adminReply.status, 200);
      assert.equal((await adminReply.text()).replaceAll('"', ''), admin);
      const echo = await fetch(base + '/api/echo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"native":true}',
      });
      assert.deepEqual(await echo.json(), { native: true });
      await Promise.all(
        Array.from({ length: 10 }, async (_, i) => {
          const id = i % 2 ? buyer : admin;
          const response = await call('/orders/me', id);
          assert.deepEqual(await response.json(), {
            id,
            admin: id === admin,
            verified: id === admin,
            caller: 'ub_caller',
          });
        }),
      );
      // Its connection isn't kept: the server would wait for it.
      last = fetch(base + '/orders/slow', { headers: { Authorization: 'Bearer ' + buyer, Connection: 'close' } });
      await slow.entered.promise;
    } finally {
      await app.close();
    }
    // The request in progress ended with its database.
    const answer = await last;
    assert.deepEqual([answer.status, ((await answer.json()) as { id: string }).id], [200, buyer]);
    assert.equal(stopped, 1);
    assert.equal(app.server.listenerCount('upgrade'), 0);
  });
}

// The other frameworks' routes of docs/get-started/sql-to-node.md (Hono's: core's sql-to-node.it.ts), and one that
// answers a text or null, its argument optional.
const NewProject = z.object({ name: z.string().trim() });
const insertProject = (db: Db, name: string) =>
  db.transaction(
    (sql) => sql<Tables<'projects'>[]>`
      INSERT INTO public.projects (owner_id, name)
      VALUES (ub.user_id(), ${name.trim()})
      RETURNING *`,
  );
const nickname = ({ known = true }: { known?: boolean }) => JSON.stringify(known ? 'Ada' : null);

class ProjectsController {
  readonly ub: Unobase;
  constructor(ub: Unobase) {
    this.ub = ub;
  }

  async create(body: unknown) {
    const given = NewProject.safeParse(body);
    if (!given.success) throw ApiError.badRequest('invalid_input', z.prettifyError(given.error));
    const [project] = await insertProject(this.ub.db, given.data.name);
    return project;
  }

  nickname(body?: { known?: boolean }) {
    return nickname(body ?? {});
  }
}
Inject(Unobase)(ProjectsController, undefined, 0);
for (const [name, ...decorators] of [
  ['create', Post('projects')],
  ['nickname', Post('nickname'), HttpCode(200), Header('Content-Type', 'application/json')],
] as const) {
  const { prototype } = ProjectsController;
  for (const decorator of decorators) decorator(prototype, name, Object.getOwnPropertyDescriptor(prototype, name)!);
  Body()(prototype, name, 0);
}
Controller()(ProjectsController);

const rewritten: Record<string, (options: UnobaseOptions) => Promise<App>> = {
  async Express(options) {
    const app = express();
    const ub = await connect.mountUnobase(app, options);
    app.use(express.json());
    app.post('/api/projects', async (req, res) => {
      const given = NewProject.safeParse(req.body);
      if (!given.success) throw ApiError.badRequest('invalid_input', z.prettifyError(given.error));
      const [project] = await insertProject(ub.db, given.data.name);
      res.status(201).json(project);
    });
    app.post('/api/nickname', (req, res) => void res.type('json').send(nickname(req.body ?? {})));
    app.use(connect.unobaseErrorHandler(ub));
    return listen(createServer(app), ub);
  },
  async Fastify(options) {
    const app = Fastify();
    await app.register(unobasePlugin, options);
    app.setErrorHandler(unobaseErrorHandler(app.ub));
    const body = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
    app.post<{ Body: { name: string } }>('/api/projects', { schema: { body } }, async (request, reply) => {
      const [project] = await insertProject(app.ub.db, request.body.name);
      return reply.code(201).send(project);
    });
    app.post<{ Body?: { known?: boolean } }>('/api/nickname', async (request, reply) =>
      reply.type('application/json').send(nickname(request.body ?? {})),
    );
    await app.listen({ port: 0, host: '127.0.0.1' });
    return { server: app.server, close: () => app.close() };
  },
};
for (const platform of ['node', 'express', 'fastify'] as const) {
  rewritten[`NestJS on ${platform}`] = (options) => startNest(options, platform, { controllers: [ProjectsController], prefix: 'api' });
}

for (const [name, startApp] of Object.entries(rewritten)) {
  test(`${name}: a SQL function rewritten as a route of its own, as the guide writes it`, async () => {
    const app = await startApp({ settings: database.env(), publicRoutes: ['/api/nickname'], features: [auth(), rpc()] });
    try {
      const base = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
      const post = (path: string, body?: object, token = '') =>
        fetch(base + path, {
          method: 'POST',
          headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }) },
          ...(body && { body: JSON.stringify(body) }),
        });
      const signup = await post('/api/auth/sign-up/email', { email: randomUUID() + '@example.com', password: 'correct-horse-battery', name: '' });
      const token = signup.headers.get('set-auth-token')!;
      const read = async (response: Response) => [response.status, response.headers.get('Content-Type')?.split(';')[0], await response.json()];

      const created = await post('/api/projects', { name: ' Tea ' }, token);
      const project = (await created.json()) as Tables<'projects'>;
      assert.deepEqual([created.status, project.name], [201, 'Tea']);
      assert.deepEqual(await (await post('/api/rpc/list_my_projects', {}, token)).json(), [project]);
      assert.equal((await post('/api/projects', { name: 'Tea' })).status, 401);
      const missing = await post('/api/projects', {}, token);
      assert.equal(missing.status, 400);
      assert.match(((await missing.json()) as { message: string }).message, /name/);
      assert.deepEqual(await read(await post('/api/nickname')), [200, 'application/json', 'Ada']); // a visitor
      assert.deepEqual(await read(await post('/api/nickname', { known: false }, token)), [200, 'application/json', null]);
    } finally {
      await app.close();
    }
  });
}

test('NestJS leaves signup bodies to Unobase and injects the authenticated user into an application service', async () => {
  const app = await startNest({ settings: database.env(), features: [auth(), rpc()] });
  try {
    const base = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
    const signup = await fetch(base + '/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: randomUUID() + '@example.com', password: 'correct-horse-battery', name: '' }),
    });
    assert.equal(signup.status, 200);
    const { user } = (await signup.json()) as { user: CurrentUser };
    const response = await fetch(base + '/orders/me', { headers: { Authorization: 'Bearer ' + signup.headers.get('set-auth-token') } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { id: user.id, admin: false, verified: false, caller: 'ub_caller' });
  } finally {
    await app.close();
  }
});
