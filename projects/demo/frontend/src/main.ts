import { bootstrapApplication } from '@angular/platform-browser';
import { createClient, loadConfig } from '@unobase/client';

import { CONFIG, EXTERNAL_AUTH } from './app/api';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// The deployment's config.json first (docs/deploy/README.md): one build for every environment. Then how the backend
// logs users in: its own accounts, or a login server (external mode, docs/auth/external-auth.md).
async function start(): Promise<void> {
  const config = await loadConfig();
  const auth = await createClient(config).authConfig();
  await bootstrapApplication(App, {
    ...appConfig,
    providers: [
      ...appConfig.providers,
      { provide: CONFIG, useValue: config },
      { provide: EXTERNAL_AUTH, useValue: auth.mode === 'external' },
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
