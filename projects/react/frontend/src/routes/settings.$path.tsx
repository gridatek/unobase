import { createFileRoute } from '@tanstack/react-router';

import { SettingsPage } from '../app';

export const Route = createFileRoute('/settings/$path')({
  component: () => <SettingsPage path={Route.useParams().path} />,
});
