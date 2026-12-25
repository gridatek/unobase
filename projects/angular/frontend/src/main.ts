// Temporal for browsers that don't have it yet (Safari before 27.3): the client reads dates as Temporal values
// (docs/database/types.md). First, before the app's code.
import 'temporal-polyfill/global';
import { bootstrapApplication } from '@angular/platform-browser';

import { App } from './app/app';
import { appConfig } from './app/app.config';

bootstrapApplication(App, appConfig).catch((err) => console.error(err));
