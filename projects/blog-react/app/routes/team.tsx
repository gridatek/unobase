import { createFileRoute, redirect } from '@tanstack/react-router';

import { session } from '../queries';
import TeamPage from '../team-page';

export const Route = createFileRoute('/team')({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(session))) throw redirect({ to: '/login' });
  },
  component: TeamPage,
});
