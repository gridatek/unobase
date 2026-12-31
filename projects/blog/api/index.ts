/** The backend: Hono with Unobase, for what is under /api. */
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import type { Unobase } from '@unobase/core';
import { email } from '@unobase/email';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { Hono } from 'hono';

import { posts } from './posts';

const running = globalThis as { blog?: Unobase };

/** `config`: the settings' file; without it, the config.yaml beside the build's server/. */
export async function startApi(config?: string) {
  // `nx serve` loads the server again at each change: the connections of the one before are closed.
  await running.blog?.close();
  const api = new Hono();
  const ub = (running.blog = await mountUnobase(api, {
    config,
    features: [auth(), jobs(), email(), admin()], // the emails leave as jobs; admins make accounts
    publicRoutes: ['/api/posts', '/api/posts/:slug'], // to read; writing needs a login
  }));
  api.route('/api/posts', posts(ub));
  api.onError(unobaseErrorHandler(ub));
  api.notFound(unobaseNotFoundHandler());
  await ub.start();
  return { api, ub };
}
