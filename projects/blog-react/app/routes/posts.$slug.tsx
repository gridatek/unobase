import { createFileRoute } from '@tanstack/react-router';

import PostPage from '../post-page';
import { post } from '../queries';

export const Route = createFileRoute('/posts/$slug')({
  loader: ({ context, params }) => context.queryClient.fetchQuery(post(params.slug)),
  component: () => <PostPage post={Route.useLoaderData()} />,
});
