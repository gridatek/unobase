import { createFileRoute } from '@tanstack/react-router';

import { AdminPage } from '../app';

export const Route = createFileRoute('/admin/$path')({
  component: () => <AdminPage path={Route.useParams().path} />,
});
