/** The framework scenario (@unobase/testing, src/frameworks.ts) in an Express app. Needs Docker. */
import express from 'express';

import { frameworkTests, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
import { requireUser, serve, unobase } from '../src/index.ts';

frameworkTests('Express', startDatabase, (backend) => {
  const app = express();
  app.use(unobase(backend));
  app.use(express.json());
  app.get('/custom/me', (req, res) => {
    res.json({ email: requireUser(req).email });
  });
  app.post('/custom/echo', (req, res) => {
    res.json({ email: requireUser(req).email, body: req.body });
  });
  app.post('/rpc/hello', (_req, res) => {
    res.json('Hello from Express');
  });
  app.post('/rpc/closed', (_req, res) => {
    res.json('closed');
  });
  app.get('/custom/open/private', (_req, res) => {
    res.json('private');
  });
  app.all('/custom/open/:name', (req, res) => {
    res.json({ name: req.params.name });
  });
  app.get('/custom/boom', () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  return serve(app, backend);
});
