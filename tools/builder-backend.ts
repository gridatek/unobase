/**
 * A builder's backend, as docs/get-started/backend.md shows it, for CI (the new-project and standalone-project jobs): Hono, with
 * the features named on the command line (every one by default), and a route of its own. CI copies it to
 * <project>/backend/src/main.ts, next to the project's unobase/, and runs it there, after npx unobase backend-config
 * (in unobase/) writes its config.yaml:
 *
 *   node src/main.ts [feature,feature…]
 */
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import type { Feature } from '@unobase/core';
import { email } from '@unobase/email';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { openapi } from '@unobase/openapi';
import { push } from '@unobase/push';
import { realtime } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { Hono } from 'hono';

const FEATURES: Record<string, () => Feature> = { auth, rpc, storage, realtime, jobs, email, push, openapi, admin };
const names = process.argv[2]?.split(',') ?? Object.keys(FEATURES);

const app = new Hono();
const ub = await mountUnobase(app, {
  features: names.map((name) => FEATURES[name]!()),
});
app.onError(unobaseErrorHandler(ub));
app.notFound(unobaseNotFoundHandler());
app.get('/api/hello', (c) => c.json({ hello: ub.getCurrentUserOrThrow().email }));
const server = createServer(getRequestListener(app.fetch));
await ub.start(server);
server.listen(ub.config.port, () => {
  ub.log('listening on port ' + ub.config.port);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void ub.close());
    void ub.stop();
  });
}
