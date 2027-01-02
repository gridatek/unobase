import { createFileRoute } from '@tanstack/react-router';

import { OrganizationPage } from '../app';

export const Route = createFileRoute('/organization/$slug/$path')({
  component: () => <OrganizationPage path={Route.useParams().path} />,
});
