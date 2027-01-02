import { createFileRoute } from '@tanstack/react-router';

import { MyNotes } from '../notes';

export const Route = createFileRoute('/')({ component: MyNotes });
