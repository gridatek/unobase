import { Routes } from '@angular/router';

import { FilesPage } from './files';
import { JobsPage } from './jobs';
import { OverviewPage } from './overview';
import { UsersPage } from './users';

export const routes: Routes = [
  { path: '', component: OverviewPage, title: 'Overview' },
  { path: 'users', component: UsersPage, title: 'Users' },
  { path: 'jobs', component: JobsPage, title: 'Jobs', data: { emails: false } },
  // Emails are the jobs of kind send_email (docs/features/email.md).
  { path: 'emails', component: JobsPage, title: 'Emails', data: { emails: true } },
  { path: 'files', component: FilesPage, title: 'Files' },
  { path: '**', redirectTo: '' },
];
