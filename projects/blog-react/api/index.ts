/** The backend: Hono with Unobase, for what is under /api. */
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import type { Unobase } from '@unobase/core';
import { email } from '@unobase/email';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { Hono } from 'hono';

import { posts } from './posts';

// The development server loads this file again at each change: the connections of the one before are closed.
const running = globalThis as { blog?: Unobase };
await running.blog?.close();

export const api = new Hono();
// Its settings, which `unobase backend-config` writes from unobase/. Built: the config.yaml beside the build's server/.
export const ub = (running.blog = await mountUnobase(api, {
  config: import.meta.env.PROD ? undefined : 'projects/blog-react/api/config.yaml',
  features: [auth(), jobs(), email(), admin()], // the emails leave as jobs; admins make accounts
  publicRoutes: ['/api/posts', '/api/posts/:slug'], // to read; writing needs a login
}));
api.route('/api/posts', posts(ub));
api.onError(unobaseErrorHandler(ub));
api.notFound(unobaseNotFoundHandler());
await ub.start();
