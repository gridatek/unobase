import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import type { Post } from '../api/posts';
import type { Route } from './+types/post-page';
import { callApi } from './call-api.server';
import { useReady } from './use-ready';
import { useUser } from './use-user';

export const loader = ({ request, params }: Route.LoaderArgs) =>
  callApi<Post>(request, `/api/posts/${encodeURIComponent(params.slug)}`);

export default function PostPage({ loaderData: post }: Route.ComponentProps) {
  const user = useUser();
  const ready = useReady();
  const navigate = useNavigate();
  const [problem, setProblem] = useState('');

  async function remove() {
    if (!confirm('Delete this post?')) return;
    try {
      const { client } = await import('./clients');
      await client.delete(`/api/posts/${post.slug}`);
      await navigate('/');
    } catch (error) {
      setProblem((error as Error).message);
    }
  }

  return (
    <article>
      <title>{post.title}</title>
      <h1>{post.title}</h1>
      <p>{post.body}</p>
      {user?.roles.includes('author') && post.author_id === user.id && (
        <footer>
          <Link to={`/posts/${post.slug}/edit`}>Edit</Link>
          <button type="button" disabled={!ready} onClick={remove}>
            Delete
          </button>
          {problem && <p role="alert">{problem}</p>}
        </footer>
      )}
    </article>
  );
}
