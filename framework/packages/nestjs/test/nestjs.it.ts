/**
 * The framework scenario (@unobase/testing, src/frameworks.ts) in NestJS on native Node HTTP and Express, through @unobase/nestjs. Needs Docker.
 *
 * Node runs these tests from their .ts files, which can't hold decorator syntax: Nest's decorators are applied here as
 * the functions they are. A project's NestJS backend uses them as usual (`@Controller()`…) and is compiled.
 */
import 'reflect-metadata';
import { describe } from 'node:test';

import { Controller, Delete, Get, Header, HttpCode, Module, Param, Post, Req, ServiceUnavailableException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { NodeAdapter } from '@nestjs/platform-node';
import { json } from 'express';

import { frameworkTests, nestedTransactions, startDatabase } from '@unobase/testing';

import { ApiError, type UnobaseRequestContext } from '@unobase/core';
import { Roles, UnobaseModule } from '../src/index.ts';

interface Request {
  unobase: UnobaseRequestContext;
  body: unknown;
}

class ProjectController {
  me(req: Request) {
    return { email: req.unobase.requireUser().email };
  }

  echo(req: Request) {
    return { email: req.unobase.requireUser().email, body: req.body as unknown };
  }

  import_(req: Request) {
    return { length: (req.body as { text: string }).text.length };
  }

  hello() {
    return JSON.stringify('Hello from NestJS');
  }

  closed() {
    return JSON.stringify('closed');
  }

  private_() {
    return JSON.stringify('private');
  }

  list() {
    return JSON.stringify('private');
  }

  pages() {
    return JSON.stringify('private');
  }

  item() {
    return JSON.stringify('private');
  }

  remove() {
    return JSON.stringify('private');
  }

  open(name: string) {
    return { name };
  }

  boom() {
    throw new ApiError(409, 'conflict', 'Boom');
  }

  taken(req: Request) {
    return req.unobase.db.transaction((sql) => sql`SELECT fn.taken()`);
  }

  admin() {
    return JSON.stringify('admin');
  }

  crash() {
    throw new Error('secret detail');
  }

  async who(req: Request) {
    return (await req.unobase.db.transaction((sql) => sql`SELECT ub.user_id() AS id`))[0];
  }

  nested(req: Request) {
    return nestedTransactions(req.unobase.db);
  }

  async work(req: Request, seconds: string) {
    await req.unobase.db.transaction((sql) => sql`SELECT fn.work(${Number(seconds)})`);
    return { done: true };
  }

  change(req: Request, seconds: string) {
    return this.work(req, seconds);
  }

  plain(req: Request) {
    return { body: req.body };
  }

  busy() {
    throw new ServiceUnavailableException('Back in 5 minutes');
  }

  shelf() {
    return JSON.stringify('shelf');
  }
}

/** `@decorator` on a method of the controller. */
function on(method: keyof ProjectController, ...decorators: MethodDecorator[]): void {
  const prototype = ProjectController.prototype;
  for (const decorator of decorators) {
    decorator(prototype, method, Object.getOwnPropertyDescriptor(prototype, method)!);
  }
}

on('me', Get('/custom/me'));
on('echo', Post('/custom/echo'), HttpCode(200));
on('import_', Post('/custom/import'), HttpCode(200));
on('hello', Post('/api/rpc/hello'), HttpCode(200), Header('Content-Type', 'application/json'));
on('closed', Post('/api/rpc/closed'), HttpCode(200), Header('Content-Type', 'application/json'));
on('private_', Get('/custom/open/private'), Header('Content-Type', 'application/json'));
on('list', Get(['/custom/open/export', '/custom/open/all', '/custom/open/report-1']), Header('Content-Type', 'application/json'));
on('pages', Get('/custom/open/pages{/*rest}'), Header('Content-Type', 'application/json'));
on('item', Get('/custom/open/:group/:item'), Header('Content-Type', 'application/json'));
on('remove', Delete('/custom/:kind/:id'), Header('Content-Type', 'application/json'));
on('open', Get('/custom/open/:name'));
on('boom', Get('/custom/boom'));
on('taken', Get('/custom/taken'));
on('admin', Get('/custom/admin'), Roles('admin'), Header('Content-Type', 'application/json'));
on('crash', Get('/custom/crash'));
on('who', Get('/custom/who'));
on('nested', Get('/custom/nested'));
on('work', Get('/custom/work/:seconds'));
on('change', Post('/custom/work/:seconds'));
on('plain', Post('/custom/plain'));
on('busy', Get('/custom/busy'));
on('shelf', Get('/api/rpc/shelf'), Header('Content-Type', 'application/json'));
for (const method of ['who', 'nested', 'work', 'change', 'plain'] as const) Req()(ProjectController.prototype, method, 0);
for (const method of ['work', 'change'] as const) Param('seconds')(ProjectController.prototype, method, 1);
Req()(ProjectController.prototype, 'me', 0);
Req()(ProjectController.prototype, 'taken', 0);
Req()(ProjectController.prototype, 'echo', 0);
Req()(ProjectController.prototype, 'import_', 0);
Param('name')(ProjectController.prototype, 'open', 0);
Controller()(ProjectController);

for (const platform of ['node', 'express']) {
  describe('NestJS on ' + platform, () => {
    frameworkTests('NestJS', startDatabase, async (options) => {
      class AppModule {}
      Module({ imports: [UnobaseModule.forRoot(options)], controllers: [ProjectController] })(AppModule);
      const settings = { logger: false, abortOnError: false } as const;
      if (platform === 'node') {
        const app = await NestFactory.create(AppModule, new NodeAdapter(), settings);
        app.useBodyParser('json', { limit: 200 * 1024 });
        await app.listen(0);
        return { port: Number(new URL(await app.getUrl()).port), close: () => app.close() };
      }
      const app = await NestFactory.create<NestExpressApplication>(AppModule, settings);
      app.use('/custom/import', json({ limit: 200 * 1024 }));
      app.useBodyParser('json');
      await app.listen(0);
      return { port: Number(new URL(await app.getUrl()).port), close: () => app.close() };
    });
  });
}
