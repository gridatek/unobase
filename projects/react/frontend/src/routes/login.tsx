import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/login')({
  beforeLoad: ({ location }) => {
    const path = new URLSearchParams(location.searchStr).has('error') ? 'error' : 'sign-in';
    throw redirect({ href: '/auth/' + path + location.searchStr, replace: true });
  },
});
