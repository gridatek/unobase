import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { AdminApi, bytes, Overview } from './admin-api';

/** Whether everything is fine, at a glance. */
@Component({
  selector: 'app-overview',
  imports: [RouterLink],
  template: `
    @if (error()) {
      <p class="bad">{{ error() }}</p>
    } @else if (overview(); as o) {
      <div class="cards">
        <div class="card">
          <h2>Users</h2>
          <div class="value">{{ o.users.total }}</div>
          <div class="muted">{{ o.users.lastSevenDays }} in the last 7 days</div>
        </div>
        <a class="card" routerLink="/jobs">
          <h2>Failed jobs</h2>
          <div class="value" [class.bad]="o.jobs.failed" [class.good]="!o.jobs.failed">{{ o.jobs.failed }}</div>
          <div class="muted">{{ o.jobs.pending }} pending, {{ o.jobs.running }} running, {{ o.jobs.done }} done</div>
        </a>
        <a class="card" routerLink="/emails">
          <h2>Emails not sent</h2>
          <div class="value" [class.bad]="o.emails.failed" [class.good]="!o.emails.failed">{{ o.emails.failed }}</div>
          <div class="muted">{{ o.emails.pending }} waiting, {{ o.emails.done }} sent</div>
        </a>
        <a class="card" routerLink="/files">
          <h2>Files</h2>
          <div class="value">{{ o.files.total }}</div>
          <div class="muted">{{ bytes(o.files.bytes) }}</div>
        </a>
        <a class="card" routerLink="/jobs">
          <h2>Schedules</h2>
          <div class="value">{{ o.schedules }}</div>
          <div class="muted">recurring jobs</div>
        </a>
        <div class="card">
          <h2>Framework</h2>
          <div class="value">{{ o.framework.version }}</div>
          <div class="muted">
            migration {{ o.framework.migration ?? '—' }} · project migration {{ o.projectMigration ?? '—' }}
          </div>
        </div>
      </div>
    } @else {
      <p class="muted">Loading…</p>
    }
  `,
})
export class OverviewPage {
  protected readonly overview = signal<Overview | null>(null);
  protected readonly error = signal('');
  protected readonly bytes = bytes;

  constructor() {
    inject(AdminApi)
      .overview()
      .then((o) => this.overview.set(o))
      .catch((e: Error) => this.error.set(e.message));
  }
}
