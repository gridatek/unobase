import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';

import type { Post } from '../api/posts';
import { useReady } from './use-ready';
import { useUser } from './use-user';

export default function PostPage({ post }: { post: Post }) {
  const user = useUser();
  const ready = useReady();
  const navigate = useNavigate();
  const [problem, setProblem] = useState('');

  async function remove() {
    if (!confirm('Delete this post?')) return;
    try {
      const { client } = await import('./clients');
      await client.delete(`/api/posts/${post.slug}`);
      await navigate({ to: '/' });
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
          <Link to="/posts/$slug/edit" params={{ slug: post.slug }}>Edit</Link>
          <button type="button" disabled={!ready} onClick={remove}>
            Delete
          </button>
          {problem && <p role="alert">{problem}</p>}
        </footer>
      )}
    </article>
  );
}
