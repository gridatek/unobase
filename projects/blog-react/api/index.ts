/** The backend: Hono with Unobase, for what is under /api. */
import type { Unobase } from '@unobase/core';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { Hono } from 'hono';

import { posts } from './posts';

// The development server loads this file again at each change: the connections of the one before are closed.
const running = globalThis as { blog?: Unobase };
await running.blog?.close();

export const api = new Hono();
// Its settings, which `unobase backend-config` writes from unobase/. The server runs from the repository's folder.
export const ub = (running.blog = await mountUnobase(api, { config: 'projects/blog-react/api/config.yaml' }));
api.route('/api/posts', posts(ub));
api.onError(unobaseErrorHandler(ub));
api.notFound(unobaseNotFoundHandler());
await ub.start();
