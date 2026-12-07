import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

import { AdminApi } from './admin-api';

/** The framework's admin app (docs/admin.md): the state of one project's database, through its backend, for the builder. */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <header>
      <h1>Admin</h1>
      <span class="muted">{{ project() }}</span>
    </header>
    <nav>
      @for (link of links; track link.path) {
        <a [routerLink]="link.path" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }">{{
          link.label
        }}</a>
      }
    </nav>
    <main><router-outlet /></main>
  `,
})
export class App {
  protected readonly links = [
    { path: '/', label: 'Overview' },
    { path: '/users', label: 'Users' },
    { path: '/jobs', label: 'Jobs' },
    { path: '/emails', label: 'Emails' },
    { path: '/files', label: 'Files' },
  ];
  protected readonly project = signal('');

  constructor() {
    inject(AdminApi)
      .overview()
      .then((o) => this.project.set(o.project))
      .catch(() => this.project.set('backend not reachable'));
  }
}
