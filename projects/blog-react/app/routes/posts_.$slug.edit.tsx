import { createFileRoute } from '@tanstack/react-router';

import WritePage from '../write-page';
import { post } from '../queries';

export const Route = createFileRoute('/posts_/$slug/edit')({
  loader: ({ context, params }) => context.queryClient.fetchQuery(post(params.slug)),
  component: () => <WritePage post={Route.useLoaderData()} />,
});
