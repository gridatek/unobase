import { Link } from 'react-router';

import type { Post } from '../api/posts';
import type { Route } from './+types/posts-page';
import { callApi } from './call-api.server';

export const loader = ({ request }: Route.LoaderArgs) => callApi<Post[]>(request, '/api/posts');

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

export default function PostsPage({ loaderData: posts }: Route.ComponentProps) {
  return (
    <>
      <title>The blog</title>
      <h1>Posts</h1>
      <ul>
        {posts.map((post) => (
          <li key={post.slug}>
            <Link to={`/posts/${post.slug}`}>{post.title}</Link>{' '}
            <time dateTime={post.published_at}>{date.format(new Date(post.published_at))}</time>
          </li>
        ))}
      </ul>
    </>
  );
}
