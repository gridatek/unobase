/**
 * The framework scenario (@unobase/testing, src/frameworks.ts) in NestJS on native Node HTTP and Express, through @unobase/nestjs. Needs Docker.
 *
 * Node runs these tests from their .ts files, which can't hold decorator syntax: Nest's decorators are applied here as
 * the functions they are. A project's NestJS backend uses them as usual (`@Controller()`…) and is compiled.
 */
import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { describe } from 'node:test';

import { Controller, Delete, Get, Header, HttpCode, Inject, Module, Param, Post, Req, ServiceUnavailableException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { NodeAdapter } from '@nestjs/platform-node';
import { json } from 'express';

import { frameworkTests, nestedTransactions, readStream, startDatabase } from '@unobase/testing';

import { ApiError } from '@unobase/core';
import { Roles, Unobase, UnobaseModule } from '../src/index.ts';

type Request = IncomingMessage & { body: unknown };

class ProjectController {
  readonly ub: Unobase;
  constructor(ub: Unobase) {
    this.ub = ub;
  }

  me() {
    return { email: this.ub.getCurrentUserOrThrow().email };
  }

  echo(req: Request) {
    return { email: this.ub.getCurrentUserOrThrow().email, body: req.body as unknown };
  }

  stream(req: Request) {
    return readStream(req, this.ub);
  }

  import_(req: Request) {
    return { length: (req.body as { text: string }).text.length };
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

  taken() {
    return this.ub.db.fn.taken();
  }

  admin() {
    return JSON.stringify('admin');
  }

  crash() {
    throw new Error('secret detail');
  }

  async limited() {
    await this.ub.rateLimitOrThrow('limited', 1, 'hour');
    return 'done';
  }

  async who() {
    return (await this.ub.db.transaction((sql) => sql`SELECT ub.user_id() AS id`))[0];
  }

  nested() {
    return nestedTransactions(this.ub.db);
  }

  async work(seconds: string) {
    await this.ub.db.transaction((sql) => sql`SELECT fn.work(${Number(seconds)})`);
    return { done: true };
  }

  change(seconds: string) {
    return this.work(seconds);
  }

  busy() {
    throw new ServiceUnavailableException('Back in 5 minutes');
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
on('stream', Post('/custom/stream'), HttpCode(200));
on('import_', Post('/custom/import'), HttpCode(200));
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
on('limited', Get('/custom/limited'));
on('nested', Get('/custom/nested'));
on('work', Get('/custom/work/:seconds'));
on('change', Post('/custom/work/:seconds'));
on('busy', Get('/custom/busy'));
for (const method of ['work', 'change'] as const) Param('seconds')(ProjectController.prototype, method, 0);
for (const method of ['echo', 'stream', 'import_'] as const) Req()(ProjectController.prototype, method, 0);
Param('name')(ProjectController.prototype, 'open', 0);
Inject(Unobase)(ProjectController, undefined, 0);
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
