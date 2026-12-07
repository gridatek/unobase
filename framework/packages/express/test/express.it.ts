/** The framework scenario (core/test/frameworks.ts) in an Express app. Needs Docker. */
import express from 'express';

import { ApiError } from '../../core/src/index.ts';
import { frameworkTests } from '../../core/test/frameworks.ts';
import { startDatabase } from '../../core/test/support.ts';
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
  app.get('/custom/boom', () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  return serve(app, backend);
});
