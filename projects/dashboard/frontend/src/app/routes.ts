import type { Routes } from '@angular/router';

import { ExternalLoginPage } from './account/external-login-page';
import { ForgotPasswordPage } from './account/forgot-password-page';
import { LoginPage } from './account/login-page';
import { ResetPasswordPage } from './account/reset-password-page';
import { TwoFactorPage } from './account/two-factor-page';
import { unobase } from './clients';
import { AccountFrame } from './layout/account-frame';
import { Frame } from './layout/frame';
import { NotAdminPage } from './not-admin-page';
import { isAdmin, loggedIn } from './session';

/** The project has the accounts: their pages. */
const ACCOUNT: Routes = [
  { path: 'login', component: LoginPage, title: 'Log in' },
  { path: 'two-factor', component: TwoFactorPage, title: 'Two-factor authentication' },
  { path: 'forgot-password', component: ForgotPasswordPage, title: 'Forgot password' },
  // Where Unobase's links go by default (docs/auth/authentication.md).
  { path: 'reset-password', component: ResetPasswordPage, title: 'New password' },
];
const MY_ACCOUNT: Routes = [
  { path: 'account', loadComponent: () => import('./my-account/my-account-page'), title: 'My account' },
];
/** The company's login server has them. */
const EXTERNAL_LOGIN: Routes = [{ path: 'login', component: ExternalLoginPage, title: 'Log in' }];

export const routes: Routes = [
  {
    path: '',
    component: AccountFrame,
    // Not at `/`: this frame would open there, empty.
    canMatch: [(_route, segments) => segments.length > 0],
    children: unobase.external ? EXTERNAL_LOGIN : ACCOUNT,
  },
  {
    path: '',
    component: Frame,
    canActivate: [loggedIn],
    children: [
      ...(unobase.external ? [] : MY_ACCOUNT),
      // Its own files: users who aren't admins never load them.
      { path: '', canMatch: [isAdmin], loadChildren: () => import('./admin/routes') },
      { path: '**', component: NotAdminPage, title: 'Not an admin' },
    ],
  },
];
