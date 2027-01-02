import {
  type ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideSemanticComponents } from '@semantic-components/ui';

import { routes } from './routes';
import { Session } from './session';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    // Messages at the top: at the bottom they cover the buttons of a user's panel.
    provideSemanticComponents({ toaster: { position: 'top-center' } }),
    provideAppInitializer(() => inject(Session).load()),
  ],
};
