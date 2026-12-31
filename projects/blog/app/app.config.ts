import { provideHttpClient, withFetch } from '@angular/common/http';
import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideClientHydration, withEventReplay, withHttpTransferCacheOptions } from '@angular/platform-browser';
import { provideRouter, withComponentInputBinding } from '@angular/router';

import { ForgotPasswordPage } from './forgot-password-page';
import { LoginPage } from './login-page';
import { PostPage } from './post-page';
import { PostsPage } from './posts-page';
import { ResetPasswordPage } from './reset-password-page';
import { SignupPage } from './signup-page';
import { loggedIn, TeamPage } from './team-page';
import { WritePage } from './write-page';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // The browser takes over the server's page, and what the server read for it: as this visitor too, since no cache
    // keeps the page for others (server.ts).
    provideClientHydration(
      withEventReplay(),
      withHttpTransferCacheOptions({ includeRequestsWithAuthHeaders: true, includeNonCacheableRequests: true }),
    ),
    provideHttpClient(withFetch()),
    provideRouter(
      [
        { path: '', component: PostsPage, title: 'The blog' },
        { path: 'posts/:slug', component: PostPage },
        { path: 'posts/:slug/edit', component: WritePage, title: 'Edit' },
        { path: 'write', component: WritePage, title: 'Write' },
        { path: 'team', component: TeamPage, title: 'The team', canActivate: [loggedIn] },
        { path: 'login', component: LoginPage, title: 'Log in' },
        { path: 'signup', component: SignupPage, title: 'Make an account' },
        { path: 'forgot-password', component: ForgotPasswordPage, title: 'Forgot your password?' },
        { path: 'reset-password', component: ResetPasswordPage, title: 'A new password' },
      ],
      withComponentInputBinding(),
    ),
  ],
};
