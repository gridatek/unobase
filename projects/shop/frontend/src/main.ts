// Temporal for browsers that don't have it yet (Safari before 27.3): the client reads dates as Temporal values
// (docs/database/types.md). Installed only where it is missing; first, before the app's code.
import 'temporal-polyfill/global';
import { bootstrapApplication } from '@angular/platform-browser';
import { loadConfig } from '@unobase/client';

import { BACKEND_URL } from './app/api';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// The deployment's config.json first (docs/deploy/README.md): one build for every environment.
async function start(): Promise<void> {
  const { backendUrl } = await loadConfig();
  await bootstrapApplication(App, {
    ...appConfig,
    providers: [...appConfig.providers, { provide: BACKEND_URL, useValue: backendUrl }],
  });
}

start().catch((err) => console.error(err));
