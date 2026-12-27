import { ApiError, type Unobase } from '@unobase/core';
import { Hono } from 'hono';

import type { Tables } from './types';

export type Post = Tables<'posts'>;

export const posts = (ub: Unobase) =>
  new Hono()
    .get('/', async (c) => c.json(await ub.db.transaction((sql) => sql<Post[]>`SELECT * FROM public.posts ORDER BY published_at DESC`)))
    .get('/:slug', async (c) => {
      const [post] = await ub.db.transaction((sql) => sql<Post[]>`SELECT * FROM public.posts WHERE slug = ${c.req.param('slug')}`);
      if (!post) throw ApiError.notFound('There is no such post.');
      return c.json(post);
    });
