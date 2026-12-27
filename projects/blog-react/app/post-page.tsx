import type { Post } from '../api/posts';
import type { Route } from './+types/post-page';
import { callApi } from './call-api.server';

export const loader = ({ request, params }: Route.LoaderArgs) =>
  callApi<Post>(request, `/api/posts/${encodeURIComponent(params.slug)}`);

export default function PostPage({ loaderData: post }: Route.ComponentProps) {
  return (
    <article>
      <title>{post.title}</title>
      <h1>{post.title}</h1>
      <p>{post.body}</p>
    </article>
  );
}
