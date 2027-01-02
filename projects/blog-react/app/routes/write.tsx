import { createFileRoute } from '@tanstack/react-router';

import WritePage from '../write-page';

export const Route = createFileRoute('/write')({
  component: WritePage,
});
