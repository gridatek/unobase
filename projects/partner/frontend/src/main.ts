import { bootstrapApplication } from '@angular/platform-browser';
import { loadConfig } from '@unobase/client';

import { CONFIG } from './app/api';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// The deployment's config.json first (docs/deploy/README.md): one build for every environment.
async function start(): Promise<void> {
  const config = await loadConfig();
  await bootstrapApplication(App, {
    ...appConfig,
    providers: [...appConfig.providers, { provide: CONFIG, useValue: config }],
  });
}

start().catch((err) => console.error(err));
