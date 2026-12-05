import { bootstrapApplication } from '@angular/platform-browser';
import { loadConfig } from '@unobase/client';

import { BACKEND_URL, STORAGE_URL } from './app/api';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// The deployment's config.json first (docs/deployment.md): one build for every environment.
loadConfig()
  .then(({ backendUrl, storageUrl }) =>
    bootstrapApplication(App, {
      ...appConfig,
      providers: [
        ...appConfig.providers,
        { provide: BACKEND_URL, useValue: backendUrl },
        { provide: STORAGE_URL, useValue: storageUrl },
      ],
    }),
  )
  .catch((err) => console.error(err));
