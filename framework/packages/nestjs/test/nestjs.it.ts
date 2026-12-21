/**
 * The framework scenario (@unobase/testing, src/frameworks.ts) in a NestJS app on Express, through @unobase/nestjs. Needs Docker.
 *
 * Node runs these tests from their .ts files, which can't hold decorator syntax: Nest's decorators are applied here as
 * the functions they are. A project's NestJS backend uses them as usual (`@Controller()`…) and is compiled.
 */
import 'reflect-metadata';

import { Controller, Delete, Get, Header, HttpCode, Module, Param, Post, Req } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { json, type Request } from 'express';

import { frameworkTests, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
import { UnobaseModule } from '../src/index.ts';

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
on('hello', Post('/rpc/hello'), HttpCode(200), Header('Content-Type', 'application/json'));
on('closed', Post('/rpc/closed'), HttpCode(200), Header('Content-Type', 'application/json'));
on('private_', Get('/custom/open/private'), Header('Content-Type', 'application/json'));
on('list', Get(['/custom/open/export', '/custom/open/all', '/custom/open/report-1']), Header('Content-Type', 'application/json'));
on('pages', Get('/custom/open/pages{/*rest}'), Header('Content-Type', 'application/json'));
on('item', Get('/custom/open/:group/:item'), Header('Content-Type', 'application/json'));
on('remove', Delete('/custom/:kind/:id'), Header('Content-Type', 'application/json'));
on('open', Get('/custom/open/:name'));
on('boom', Get('/custom/boom'));
Req()(ProjectController.prototype, 'me', 0);
Req()(ProjectController.prototype, 'echo', 0);
Req()(ProjectController.prototype, 'import_', 0);
Param('name')(ProjectController.prototype, 'open', 0);
Controller()(ProjectController);

frameworkTests('NestJS', startDatabase, async (options) => {
  class AppModule {}
  Module({ imports: [UnobaseModule.forRoot(options)], controllers: [ProjectController] })(AppModule);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false, abortOnError: false });
  app.use('/custom/import', json({ limit: 200 * 1024 }));
  // Nest adds its own parser only when there is none: the other routes' is asked for.
  app.useBodyParser('json');
  await app.listen(0);
  return { port: Number(new URL(await app.getUrl()).port), close: () => app.close() };
});
