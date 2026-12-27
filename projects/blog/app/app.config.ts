import { provideHttpClient, withFetch } from '@angular/common/http';
import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';
import { provideRouter, withComponentInputBinding } from '@angular/router';

import { PostPage } from './post-page';
import { PostsPage } from './posts-page';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // The browser takes over the server's page, and what the server read for it.
    provideClientHydration(withEventReplay()),
    provideHttpClient(withFetch()),
    provideRouter(
      [
        { path: '', component: PostsPage, title: 'The blog' },
        { path: 'posts/:slug', component: PostPage },
      ],
      withComponentInputBinding(),
    ),
  ],
};
