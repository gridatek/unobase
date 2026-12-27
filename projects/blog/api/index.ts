/** The backend: Hono with Unobase, for what is under /api. */
import type { Unobase } from '@unobase/core';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { Hono } from 'hono';

import { posts } from './posts';

const running = globalThis as { blog?: Unobase };

export async function startApi() {
  // `nx serve` loads the server again at each change: the connections of the one before are closed.
  await running.blog?.close();
  const api = new Hono();
  // Its settings, which `unobase backend-config` writes from unobase/. The server runs from the repository's folder.
  const ub = (running.blog = await mountUnobase(api, { config: 'projects/blog/api/config.yaml' }));
  api.route('/api/posts', posts(ub));
  api.onError(unobaseErrorHandler(ub));
  api.notFound(unobaseNotFoundHandler());
  await ub.start();
  return { api, ub };
}
