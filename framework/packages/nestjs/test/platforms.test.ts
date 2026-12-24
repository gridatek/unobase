import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Body, Controller, Get, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import { TEST_SETTINGS } from '@unobase/testing/settings';

import { CurrentUser, Roles, UnobaseModule } from '../src/index.ts';

class ExampleController {
  echo(body: unknown) {
    return { body };
  }
  profile(user: CurrentUser) {
    return { id: user.id };
  }
}

const controller = ExampleController.prototype;
Post('echo')(controller, 'echo', Object.getOwnPropertyDescriptor(controller, 'echo')!);
Body()(controller, 'echo', 0);
Get('profile')(controller, 'profile', Object.getOwnPropertyDescriptor(controller, 'profile')!);
Roles('admin')(controller, 'profile', Object.getOwnPropertyDescriptor(controller, 'profile')!);
CurrentUser()(controller, 'profile', 0);
Controller('example')(ExampleController);

for (const platform of ['node', 'express', 'fastify']) {
  test('NestJS on ' + platform + ' handles prefixed routes, body parsing, identity and shutdown', async () => {
    let stopped = 0;
    class AppModule {}
    Module({
      imports: [UnobaseModule.forRoot({
        settings: TEST_SETTINGS,
        publicRoutes: ['/api/example/echo'],
        features: [{
          name: 'test',
          setup(context) {
            context.sessions = {
              async session(token) {
                if (!token) return null;
                return {
                  user: { id: token, email: 'user@example.com', emailVerified: true, name: '', image: null, roles: [token], twoFactor: false },
                  twoFactor: false, twoFactorMissing: false, tokenRoles: null,
                };
              },
            };
          },
          routes({ app }) {
            app.get('/test', (c) => c.json({ source: 'Unobase' }));
          },
          stop() { stopped++; },
        }],
      })],
      controllers: [ExampleController],
    })(AppModule);
    const options = { logger: false, abortOnError: false } as const;
    const app = platform === 'express'
      ? await NestFactory.create(AppModule, options)
      : await NestFactory.create(AppModule, platform === 'node' ? new NodeAdapter() : new FastifyAdapter(), options);
    try {
      app.setGlobalPrefix('api');
      await app.listen(0, '127.0.0.1');
      const base = await app.getUrl();
      const get = (path: string, token?: string) =>
        fetch(base + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
      assert.deepEqual(await (await get('/test', 'user')).json(), { source: 'Unobase' });
      const echo = await fetch(base + '/api/example/echo', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"value":42}',
      });
      assert.equal(echo.status, 201);
      assert.deepEqual(await echo.json(), { body: { value: 42 } });
      assert.equal((await get('/api/example/profile')).status, 401);
      const denied = await get('/api/example/profile', 'user');
      assert.equal(denied.status, 403);
      assert.equal((await denied.json() as { error: string }).error, 'forbidden');
      assert.deepEqual(await (await get('/api/example/profile', 'admin')).json(), { id: 'admin' });
    } finally {
      await app.close();
    }
    assert.equal(stopped, 1);
  });
}
