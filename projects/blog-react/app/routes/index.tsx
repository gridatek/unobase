import { createFileRoute } from '@tanstack/react-router';

import PostsPage from '../posts-page';
import { posts } from '../queries';

export const Route = createFileRoute('/')({
  loader: ({ context }) => context.queryClient.fetchQuery(posts),
  component: () => <PostsPage posts={Route.useLoaderData()} />,
});
