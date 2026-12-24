/** The framework scenario (@unobase/testing, src/frameworks.ts) in an Express app. Needs Docker. */
import { createServer } from 'node:http';
import express from 'express';

import { frameworkTests, listenHttp, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '../src/index.ts';

frameworkTests('Express', startDatabase, async (options) => {
  const app = express();
  const runtime = await mountUnobase(app, options);
  app.use('/custom/import', express.json({ limit: 200 * 1024 }));
  app.use(express.json());
  app.get('/custom/me', (req, res) => {
    res.json({ email: req.unobase.requireUser().email });
  });
  app.post('/custom/echo', (req, res) => {
    res.json({ email: req.unobase.requireUser().email, body: req.body });
  });
  app.post('/custom/import', (req, res) => {
    res.json({ length: (req.body as { text: string }).text.length });
  });
  app.post('/api/rpc/hello', (_req, res) => {
    res.json('Hello from Express');
  });
  app.post('/api/rpc/closed', (_req, res) => {
    res.json('closed');
  });
  app.get('/custom/open/private', (_req, res) => {
    res.json('private');
  });
  app.get(['/custom/open/export', '/custom/open/all'], (_req, res) => {
    res.json('private');
  });
  app.get(/^\/custom\/open\/report-\d+$/, (_req, res) => {
    res.json('private');
  });
  app.all('/custom/open/pages{/*rest}', (_req, res) => {
    res.json('private');
  });
  app.get('/custom/open/:group/:item', (_req, res) => {
    res.json('private');
  });
  app.delete('/custom/:kind/:id', (_req, res) => {
    res.json('private');
  });
  app.get('/custom/open/:name', (req, res) => {
    res.json({ name: req.params.name });
  });
  app.get('/custom/boom', () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  app.get('/custom/taken', async (req, res) => {
    res.json(await req.unobase.db.transaction((sql) => sql`SELECT fn.taken()`));
  });
  app.get('/custom/admin', roleGuard('admin'), (_req, res) => {
    res.json('admin');
  });
  app.get('/custom/crash', () => {
    throw new Error('secret detail');
  });
  app.use(unobaseNotFoundHandler());
  app.use(unobaseErrorHandler(runtime));
  return listenHttp(createServer(app), runtime);
});
