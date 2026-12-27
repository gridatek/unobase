import { type SubmitEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import type { Post } from '../api/posts';
import { useUser } from './use-user';

export default function WritePage() {
  const user = useUser();
  const navigate = useNavigate();
  // Until the browser has taken over the page, then while the post is sent.
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState('');
  useEffect(() => setBusy(false), []);

  async function publish(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const { client } = await import('./clients');
      const post = await client.post<Post>('/api/posts', { title: form.get('title'), body: form.get('body') });
      await navigate(`/posts/${post.slug}`);
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <title>Write</title>
      <h1>Write</h1>
      {user?.roles.includes('author') ? (
        <form onSubmit={publish}>
          <label>
            Title <input name="title" required />
          </label>
          <label>
            Text <textarea name="body" rows={10} required />
          </label>
          <button disabled={busy}>Publish</button>
          {problem && <p role="alert">{problem}</p>}
        </form>
      ) : (
        <p role="alert">Only authors write here.</p>
      )}
    </>
  );
}
