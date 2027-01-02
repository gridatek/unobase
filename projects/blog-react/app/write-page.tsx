import { useNavigate } from '@tanstack/react-router';

import type { Post } from '../api/posts';
import { Form, type Written } from './form';
import { useReady } from './use-ready';
import { useUser } from './use-user';

/** At /posts/:slug/edit, the post to change; at /write, a new one. */
export default function WritePage({ post }: { post?: Post }) {
  // Hydration can reset server-rendered fields to their initial values.
  const ready = useReady();
  const user = useUser();
  const navigate = useNavigate();
  const title = post ? 'Edit' : 'Write';

  async function save({ title, body }: Written) {
    const { client } = await import('./clients');
    const { slug } = post
      ? await client.put<Post>(`/api/posts/${post.slug}`, { title, body })
      : await client.post<Post>('/api/posts', { title, body });
    await navigate({ to: '/posts/$slug', params: { slug } });
  }

  return (
    <>
      <title>{title}</title>
      <h1>{title}</h1>
      {!user?.roles.includes('author') ? (
        <p role="alert">Only authors write here.</p>
      ) : post && post.author_id !== user.id ? (
        <p role="alert">This post is someone else’s.</p>
      ) : (
        <Form button={post ? 'Save' : 'Publish'} send={save}>
          <label>
            Title <input disabled={!ready} name="title" defaultValue={post?.title} required />
          </label>
          <label>
            Text <textarea disabled={!ready} name="body" rows={10} defaultValue={post?.body} required />
          </label>
        </Form>
      )}
    </>
  );
}
