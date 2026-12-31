import type { Routes } from '@angular/router';

import { unobase } from '../clients';
import { readsTables } from '../session';

import { EmailsPage } from './emails-page';
import { ExternalUsersPage } from './external-users-page';
import { FilesPage } from './files-page';
import { JobsPage } from './jobs-page';
import { OverviewPage } from './overview-page';
import { TableRows } from './table-rows';
import { TablesPage } from './tables-page';
import { UsersPage } from './users-page';

export default [
  { path: '', component: OverviewPage, title: 'Overview' },
  { path: 'users', component: unobase.external ? ExternalUsersPage : UsersPage, title: 'Users' },
  { path: 'jobs', component: JobsPage, title: 'Jobs' },
  { path: 'emails', component: EmailsPage, title: 'Emails' },
  { path: 'files', component: FilesPage, title: 'Files' },
  {
    path: 'tables',
    component: TablesPage,
    canMatch: [readsTables],
    title: 'Tables',
    children: [{ path: ':name', component: TableRows, title: ({ params }) => params['name'] }],
  },
  { path: '**', redirectTo: '/' },
] satisfies Routes;
