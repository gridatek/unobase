import type { Routes } from '@angular/router';

import { EmailsPage } from './emails-page';
import { FilesPage } from './files-page';
import { JobsPage } from './jobs-page';
import { OverviewPage } from './overview-page';
import { UsersPage } from './users-page';

export default [
  { path: '', component: OverviewPage, title: 'Overview' },
  { path: 'users', component: UsersPage, title: 'Users' },
  { path: 'jobs', component: JobsPage, title: 'Jobs' },
  { path: 'emails', component: EmailsPage, title: 'Emails' },
  { path: 'files', component: FilesPage, title: 'Files' },
  { path: '**', redirectTo: '/' },
] satisfies Routes;
