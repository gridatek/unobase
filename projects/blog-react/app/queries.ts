import { queryOptions } from '@tanstack/react-query';
import { notFound } from '@tanstack/react-router';
import { createIsomorphicFn } from '@tanstack/react-start';

import type { Post } from '../api/posts';

const get = createIsomorphicFn()
  .server(async (path: string) => (await import('./call-api.server')).readApi(path))
  .client((path: string) => fetch(path));

async function read<T>(path: string): Promise<T> {
  const response = await get(path);
  if (response.status === 404) throw notFound();
  if (!response.ok) throw new Error('Could not read ' + path);
  return response.json();
}

type User = { id: string; name: string; roles: string[] };

export const session = queryOptions({
  queryKey: ['session'],
  queryFn: async () => {
    const data = await read<{ user: User } | null>('/api/auth/get-session');
    if (!data) return null;
    // Only the fields shown on the page belong in the HTML.
    const { id, name, roles } = data.user;
    return { id, name, roles };
  },
});

export const posts = queryOptions({ queryKey: ['posts'], queryFn: () => read<Post[]>('/api/posts') });

export const post = (slug: string) => queryOptions({
  queryKey: ['posts', slug],
  queryFn: () => read<Post>('/api/posts/' + encodeURIComponent(slug)),
});
