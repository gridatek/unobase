import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { EnvironmentBar } from './layout/environment-bar';
import { Toasts } from './layout/toasts';

@Component({
  selector: 'app-root',
  imports: [EnvironmentBar, RouterOutlet, Toasts],
  template: `
    <app-environment-bar />
    <router-outlet />
    <app-toasts />
  `,
})
export class App {}
