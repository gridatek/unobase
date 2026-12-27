import { bootstrapApplication } from '@angular/platform-browser';
import { createClient, loadConfig } from '@unobase/client';

import {
  AUTH_CLIENT_ID,
  BACKEND_URL,
  EXTERNAL_AUTH,
  STORAGE_URL,
} from './app/api';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// The deployment's config.json first (docs/deploy/README.md): one build for every environment. Then how the backend
// logs users in: its own accounts, or a login server (external mode, docs/auth/external-auth.md).
async function start(): Promise<void> {
  const { backendUrl, storageUrl, authClientId } = await loadConfig();
  const auth = await createClient({ backendUrl }).authConfig();
  await bootstrapApplication(App, {
    ...appConfig,
    providers: [
      ...appConfig.providers,
      { provide: BACKEND_URL, useValue: backendUrl },
      { provide: STORAGE_URL, useValue: storageUrl },
      { provide: EXTERNAL_AUTH, useValue: auth.mode === 'external' },
      { provide: AUTH_CLIENT_ID, useValue: authClientId },
    ],
  });
}

start().catch((err) => {
  console.error(err);
  const message = document.createElement('p');
  message.role = 'alert';
  message.textContent = 'The demo could not start. Check your connection and try again.';
  const reload = document.createElement('button');
  reload.textContent = 'Reload';
  reload.onclick = () => location.reload();
  document.querySelector('app-root')!.replaceChildren(message, reload);
});
