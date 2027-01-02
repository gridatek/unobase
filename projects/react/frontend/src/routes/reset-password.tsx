import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/reset-password')({
  beforeLoad: ({ location }) => {
    const path = 'reset-password';
    throw redirect({ href: '/auth/' + path + location.searchStr, replace: true });
  },
});
