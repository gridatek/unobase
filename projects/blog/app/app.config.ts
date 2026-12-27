import { provideHttpClient, withFetch } from '@angular/common/http';
import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideClientHydration, withEventReplay, withHttpTransferCacheOptions } from '@angular/platform-browser';
import { provideRouter, withComponentInputBinding } from '@angular/router';

import { LoginPage } from './login-page';
import { PostPage } from './post-page';
import { PostsPage } from './posts-page';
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
        { path: 'login', component: LoginPage, title: 'Log in' },
        { path: 'write', component: WritePage, title: 'Write' },
      ],
      withComponentInputBinding(),
    ),
  ],
};
