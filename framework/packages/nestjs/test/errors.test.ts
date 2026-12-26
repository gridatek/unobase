/** Unobase answers its own errors and PostgreSQL's in a NestJS app; every other one stays Nest's. No database. */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type ArgumentsHost, BadRequestException, Catch, Controller, type ExceptionFilter, Get, HttpException, Module, Param, ServiceUnavailableException,
} from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import { ApiError } from '@unobase/core';
import { TEST_SETTINGS } from '@unobase/testing/settings';
import postgres from 'postgres';

import { CurrentUser, Roles, UnobaseModule } from '../src/index.ts';

const ERRORS: Record<string, () => Error> = {
  api: () => new ApiError(409, 'conflict', 'Boom'),
  taken: () =>
    Object.assign(new postgres.PostgresError('Name taken'), { code: '23505', constraint_name: 'things_name_key' }),
  // What ValidationPipe throws: the list of what is wrong.
  invalid: () => new BadRequestException(['name must be a string', 'age must be a number']),
  busy: () => new ServiceUnavailableException('Back in 5 minutes'),
  crash: () => new Error('secret detail'),
};

class ErrorsController {
  fail(name: string) {
    throw ERRORS[name]!();
  }

  admin() {
    return 'admin';
  }

  me(user: CurrentUser) {
    return user;
  }
}
const controller = ErrorsController.prototype;
Get(':name')(controller, 'fail', Object.getOwnPropertyDescriptor(controller, 'fail')!);
Param('name')(controller, 'fail', 0);
for (const [name, ...decorators] of [['admin', Get('needs/role'), Roles('admin')], ['me', Get('needs/user')]] as const) {
  for (const decorator of decorators) decorator(controller, name, Object.getOwnPropertyDescriptor(controller, name)!);
}
CurrentUser()(controller, 'me', 0);
Controller('errors')(ErrorsController);

/** The filter for every error of Nest's guide: Nest's exceptions have a status and an answer, anything else is a 500. */
class CatchEverything implements ExceptionFilter {
  private readonly host: HttpAdapterHost;
  constructor(host: HttpAdapterHost) {
    this.host = host;
  }

  catch(error: unknown, host: ArgumentsHost) {
    const [status, answer] = error instanceof HttpException ? [error.getStatus(), error.getResponse()] : [500, 'unknown'];
    this.host.httpAdapter.reply(host.switchToHttp().getResponse(), { ours: answer }, status);
  }
}
Catch()(CatchEverything);

for (const platform of ['node', 'express', 'fastify']) {
  test(`NestJS on ${platform}: the app's own filter for every error gets Unobase's with their status and answer`, async () => {
    class AppModule {}
    Module({ imports: [UnobaseModule.forRoot({ settings: TEST_SETTINGS })], controllers: [ErrorsController] })(AppModule);
    const options = { logger: false, abortOnError: false } as const;
    const app = platform === 'express'
      ? await NestFactory.create(AppModule, options)
      : await NestFactory.create(AppModule, platform === 'node' ? new NodeAdapter() : new FastifyAdapter(), options);
    app.useGlobalFilters(new CatchEverything(app.get(HttpAdapterHost)));
    try {
      await app.listen(0, '127.0.0.1');
      const base = await app.getUrl();
      const answer = async (path: string) => {
        const response = await fetch(base + path);
        return [response.status, ((await response.json()) as { ours: unknown }).ours];
      };
      assert.deepEqual(await answer('/errors/api'), [409, { error: 'conflict', message: 'Boom' }]);
      assert.deepEqual(await answer('/errors/taken'), [409, { error: 'conflict', message: 'Name taken', constraint: 'things_name_key' }]);
      for (const path of ['/errors/needs/role', '/errors/needs/user']) {
        assert.deepEqual(await answer(path), [401, { error: 'unauthorized', message: 'Not logged in' }], path);
      }
      assert.deepEqual(await answer('/errors/crash'), [500, 'unknown']);
    } finally {
      await app.close();
    }
  });

  test(`NestJS on ${platform}: Unobase answers its errors and PostgreSQL's, Nest its own`, async () => {
    class AppModule {}
    Module({ imports: [UnobaseModule.forRoot({ settings: TEST_SETTINGS })], controllers: [ErrorsController] })(AppModule);
    const options = { logger: false, abortOnError: false } as const;
    const app = platform === 'express'
      ? await NestFactory.create(AppModule, options)
      : await NestFactory.create(AppModule, platform === 'node' ? new NodeAdapter() : new FastifyAdapter(), options);
    try {
      await app.listen(0, '127.0.0.1');
      const base = await app.getUrl();
      const answer = async (path: string) => {
        const response = await fetch(base + path);
        return [response.status, await response.json()];
      };
      assert.deepEqual(await answer('/errors/api'), [409, { error: 'conflict', message: 'Boom' }]);
      assert.deepEqual(await answer('/errors/taken'), [
        409, { error: 'conflict', message: 'Name taken', constraint: 'things_name_key' },
      ]);
      assert.deepEqual(await answer('/errors/invalid'), [
        400, { statusCode: 400, error: 'Bad Request', message: ['name must be a string', 'age must be a number'] },
      ]);
      assert.deepEqual(await answer('/errors/busy'), [
        503, { statusCode: 503, error: 'Service Unavailable', message: 'Back in 5 minutes' },
      ]);
      assert.deepEqual(await answer('/errors/crash'), [500, { statusCode: 500, message: 'Internal server error' }]);
      assert.deepEqual(await answer('/nothing'), [404, { statusCode: 404, error: 'Not Found', message: 'Cannot GET /nothing' }]);
    } finally {
      await app.close();
    }
  });
}
