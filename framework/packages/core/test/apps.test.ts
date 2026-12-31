/** A project's apps (docs/get-started/configuration.md, "The apps"): which is the backend, which have pages, what is refused. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readApps } from '../src/apps.ts';

const WEB = { 'apps.web.type': 'frontend', 'apps.web.url': 'https://app.example.com' };
const API = { 'apps.api.type': 'backend', 'apps.api.url': 'https://api.example.com', 'apps.api.port': '3000' };
const DASHBOARD = { 'apps.dashboard.type': 'frontend', 'apps.dashboard.url': 'https://admin.example.com' };

const read = (settings: Record<string, string>) => {
  const problems: string[] = [];
  return { ...readApps({ 'auth.mode': 'default', ...settings }, problems), problems };
};
const refused = (settings: Record<string, string>) => read(settings).problems;

test('one backend and its frontends, or one server for both', () => {
  assert.deepEqual(read({ ...WEB, ...API }), { server: 'api', pages: ['web'], main: 'web', problems: [] });
  const blog = { 'apps.blog.type': 'fullstack', 'apps.blog.url': 'https://blog.example.com', 'apps.blog.port': '3000' };
  assert.deepEqual(read(blog), { server: 'blog', pages: ['blog'], main: 'blog', problems: [] });
  // And its dashboard, apart.
  assert.deepEqual(read({ ...DASHBOARD, ...blog, 'apps.blog.main': 'true' }), { server: 'blog', pages: ['dashboard', 'blog'], main: 'blog', problems: [] });
});

test('what is missing or in the wrong app is named', () => {
  assert.deepEqual(refused({}), ["apps is required: the project's frontend and its backend, or one app for both (type: fullstack)"]);
  assert.deepEqual(refused(API), ['apps: no frontend: an app with type: frontend, or one server for both (type: fullstack)']);
  assert.deepEqual(refused(WEB), ['apps: no backend: an app with type: backend, or one server for both (type: fullstack)']);
  assert.deepEqual(refused({ ...WEB, ...API, 'apps.old.type': 'backend' }), ['apps: one backend for a project, there are several: api, old']);
  // A type that isn't one: said alone, the rest depends on it.
  assert.deepEqual(refused({ ...WEB, ...API, 'apps.web.type': 'website' }), ['apps.web.type must be one of frontend, backend, fullstack, got: website']);
  assert.deepEqual(refused({ ...WEB, ...API, 'apps.wbe.url': 'https://app.example.com' }), ['apps.wbe.type is required']);
  // What only a backend has, or only pages.
  assert.deepEqual(refused({ ...WEB, ...API, 'apps.web.port': '3000', 'apps.api.main': 'false', 'apps.api.auth-client-id': 'x' }), [
    'apps.web.port: not for a frontend',
    'apps.api.main: not for a backend',
    'apps.api.auth-client-id: not for a backend',
  ]);
  assert.deepEqual(refused({ ...WEB, ...API, 'apps.api.email.templates.password-reset.text': 'Hi' }), [
    'apps.api.email.templates.password-reset.text: not for a backend',
  ]);
  assert.deepEqual(refused({ ...WEB, ...API, 'apps.web.auth-client-id': 'shop' }), ['apps.web.auth-client-id needs auth.mode: external']);
  assert.deepEqual(refused({ ...WEB, ...API, 'apps.web.auth-client-id': 'shop', 'auth.mode': 'external' }), []);
});

test('several frontends: main: true in the one where the links in emails go', () => {
  const two = { ...WEB, ...API, ...DASHBOARD };
  const choose = 'apps: several frontends (web, dashboard): main: true in the one where the links in emails go';
  assert.deepEqual(refused(two), [choose]);
  assert.deepEqual(refused({ ...two, 'apps.web.main': 'false' }), [choose]);
  assert.deepEqual(refused({ ...two, 'apps.web.main': 'true', 'apps.dashboard.main': 'true' }), ['apps: main: true in one frontend only: web, dashboard']);
  assert.deepEqual(refused({ ...two, 'apps.web.main': 'yes' }), ['apps.web.main must be true or false, got: yes']);
  assert.equal(read({ ...two, 'apps.dashboard.main': 'true' }).main, 'dashboard');
});
