import { createFileRoute } from '@tanstack/react-router';

import { AuthPage } from '../app';

export const Route = createFileRoute('/auth/$path')({
  component: () => <AuthPage path={Route.useParams().path} />,
});
