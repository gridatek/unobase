import { createFileRoute } from '@tanstack/react-router';

import SignupPage from '../signup-page';

export const Route = createFileRoute('/signup')({
  component: SignupPage,
});
