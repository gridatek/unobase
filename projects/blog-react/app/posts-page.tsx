import { Link } from '@tanstack/react-router';

import type { Post } from '../api/posts';

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

export default function PostsPage({ posts }: { posts: Post[] }) {
  return (
    <>
      <title>The blog</title>
      <h1>Posts</h1>
      <ul>
        {posts.map((post) => (
          <li key={post.slug}>
            <Link to="/posts/$slug" params={{ slug: post.slug }}>{post.title}</Link>{' '}
            <time dateTime={post.published_at}>{date.format(new Date(post.published_at))}</time>
          </li>
        ))}
      </ul>
    </>
  );
}
