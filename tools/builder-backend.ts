/**
 * A builder's backend, as docs/get-started/backend.md shows it, for CI (the new-project and standalone-project jobs): Hono, with
 * the pieces named on the command line (every one by default), and a route of its own. CI copies it to
 * <project>/backend/src/main.ts, next to the project's unobase/, and runs it there, after npx unobase backend-config
 * (in unobase/) writes its config.yaml:
 *
 *   node src/main.ts [piece,piece…]
 */
import { resolve } from 'node:path';

import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { createBackend, type Piece } from '@unobase/core';
import { email } from '@unobase/email';
import { requireUser, serve, unobase } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { openapi } from '@unobase/openapi';
import { realtime } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { Hono } from 'hono';

const PIECES: Record<string, () => Piece> = { auth, rpc, storage, realtime, jobs, email, openapi, admin };
const names = process.argv[2]?.split(',') ?? Object.keys(PIECES);

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'),
  pieces: names.map((name) => PIECES[name]!()),
});
const app = new Hono();
app.use(unobase(backend));
app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
await serve(app, backend);
