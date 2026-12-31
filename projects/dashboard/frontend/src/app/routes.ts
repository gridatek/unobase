import type { Routes } from '@angular/router';

import { ForgotPasswordPage } from './account/forgot-password-page';
import { LoginPage } from './account/login-page';
import { ResetPasswordPage } from './account/reset-password-page';
import { TwoFactorPage } from './account/two-factor-page';
import { AccountFrame } from './layout/account-frame';
import { Frame } from './layout/frame';
import { NotAdminPage } from './not-admin-page';
import { isAdmin, loggedIn } from './session';

export const routes: Routes = [
  {
    path: '',
    component: AccountFrame,
    // Not at `/`: this frame would open there, empty.
    canMatch: [(_route, segments) => segments.length > 0],
    children: [
      { path: 'login', component: LoginPage, title: 'Log in' },
      { path: 'two-factor', component: TwoFactorPage, title: 'Two-factor authentication' },
      { path: 'forgot-password', component: ForgotPasswordPage, title: 'Forgot password' },
      // Where Unobase's links go by default (docs/auth/authentication.md).
      { path: 'reset-password', component: ResetPasswordPage, title: 'New password' },
    ],
  },
  {
    path: '',
    component: Frame,
    canActivate: [loggedIn],
    children: [
      { path: 'account', loadComponent: () => import('./my-account/my-account-page'), title: 'My account' },
      // Its own files: users who aren't admins never load them.
      { path: '', canMatch: [isAdmin], loadChildren: () => import('./admin/routes') },
      { path: '**', component: NotAdminPage, title: 'Not an admin' },
    ],
  },
];
