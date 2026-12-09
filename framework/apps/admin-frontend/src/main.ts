import { bootstrapApplication } from '@angular/platform-browser';
import { createClient, loadConfig } from '@unobase/client';

import { AUTH_CLIENT_ID, BACKEND_URL, EXTERNAL_AUTH } from './app/api';
import { App } from './app/app';
import { appConfig } from './app/app.config';

// As in the project frontends: the deployment's config.json first (docs/deploy/README.md), one build for every
// environment. Then how the backend logs users in: its own accounts, or a login server (docs/auth/external-auth.md).
async function start(): Promise<void> {
  const { backendUrl, authClientId } = await loadConfig();
  const auth = await createClient({ baseUrl: backendUrl }).auth.config();
  await bootstrapApplication(App, {
    ...appConfig,
    providers: [
      ...appConfig.providers,
      { provide: BACKEND_URL, useValue: backendUrl },
      { provide: EXTERNAL_AUTH, useValue: auth.mode === 'external' },
      { provide: AUTH_CLIENT_ID, useValue: authClientId },
    ],
  });
}

start().catch((err) => console.error(err));
