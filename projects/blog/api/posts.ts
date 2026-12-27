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
    })
    .post('/', async (c) => {
      ub.hasRoleOrThrow('author');
      const { title, body } = written(await c.req.json());
      const slug = slugOf(title);
      if (!slug) throw ApiError.badRequest('invalid_title', 'The title needs a letter from a to z or a digit, for the address of the post.');
      const [post] = await ub.db.transaction(
        (sql) => sql<Post[]>`
          INSERT INTO public.posts (slug, title, body, author_id)
          VALUES (${slug}, ${title}, ${body}, ${ub.getCurrentUserOrThrow().id})
          ON CONFLICT (slug) DO NOTHING
          RETURNING *`,
      );
      if (!post) throw new ApiError(409, 'post_exists', 'There is already a post with this title.');
      return c.json(post, 201);
    })
    // Its address stays, whatever its title: links to it still work.
    .put('/:slug', async (c) => {
      ub.hasRoleOrThrow('author');
      const { title, body } = written(await c.req.json());
      const [post] = await ub.db.transaction(
        (sql) => sql<Post[]>`
          UPDATE public.posts SET title = ${title}, body = ${body}
          WHERE slug = ${c.req.param('slug')} AND author_id = ${ub.getCurrentUserOrThrow().id}
          RETURNING *`,
      );
      if (!post) throw ApiError.notFound('You have no such post.');
      return c.json(post);
    })
    .delete('/:slug', async (c) => {
      ub.hasRoleOrThrow('author');
      const { count } = await ub.db.transaction(
        (sql) => sql`DELETE FROM public.posts WHERE slug = ${c.req.param('slug')} AND author_id = ${ub.getCurrentUserOrThrow().id}`,
      );
      if (count === 0) throw ApiError.notFound('You have no such post.');
      return c.body(null, 204);
    });

/** What an author sent, checked. */
function written(sent: Partial<Record<'title' | 'body', unknown>> | null): { title: string; body: string } {
  const { title, body } = sent ?? {};
  if (typeof title !== 'string' || typeof body !== 'string' || !title.trim() || !body.trim()) {
    throw ApiError.badRequest('invalid_post', 'A post has a title and a text.');
  }
  return { title: title.trim(), body };
}

/** "Déjà vu!" is at /posts/deja-vu. */
const slugOf = (title: string) =>
  title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-|-$/g, '');
