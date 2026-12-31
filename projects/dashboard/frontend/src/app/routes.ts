import type { Routes } from '@angular/router';

import { ForgotPasswordPage } from './account/forgot-password-page';
import { LoginPage } from './account/login-page';
import { ResetPasswordPage } from './account/reset-password-page';
import { SignupPage } from './account/signup-page';
import { TwoFactorPage } from './account/two-factor-page';
import { FilesPage } from './files-page';
import { AccountFrame } from './layout/account-frame';
import { Frame } from './layout/frame';
import { NotesPage } from './notes-page';
import { adminOnly, loggedIn } from './session';

export const routes: Routes = [
  {
    path: '',
    component: Frame,
    canActivate: [loggedIn],
    children: [
      { path: '', component: NotesPage, title: 'Notes' },
      { path: 'files', component: FilesPage, title: 'Files' },
      { path: 'settings', loadComponent: () => import('./settings/settings-page'), title: 'Settings' },
      // Its own files: users who aren't admins never load them.
      { path: 'admin', canActivate: [adminOnly], loadChildren: () => import('./admin/routes') },
    ],
  },
  // After the app's pages: at `/`, the first frame opens.
  {
    path: '',
    component: AccountFrame,
    children: [
      { path: 'login', component: LoginPage, title: 'Log in' },
      { path: 'two-factor', component: TwoFactorPage, title: 'Two-factor authentication' },
      { path: 'signup', component: SignupPage, title: 'Sign up' },
      { path: 'forgot-password', component: ForgotPasswordPage, title: 'Forgot password' },
      // Where Unobase's links go by default (docs/auth/authentication.md).
      { path: 'reset-password', component: ResetPasswordPage, title: 'New password' },
    ],
  },
  { path: '**', redirectTo: '' },
];
