import { Component, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ScCard, ScCardDescription, ScCardHeader, ScCardTitle } from '@semantic-components/ui';

import { Problem } from '../layout/problem';
import { size } from '../sizes';
import { adminApi } from './admin-api';

/** Whether everything is fine, at a glance. */
@Component({
  selector: 'app-overview-page',
  imports: [Problem, RouterLink, ScCard, ScCardDescription, ScCardHeader, ScCardTitle],
  template: `
    <h1 class="text-2xl font-semibold tracking-tight">Overview</h1>
    <app-problem [text]="overview.error()?.message" />
    @if (overview.hasValue()) {
      @let o = overview.value();
      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <a routerLink="users">
          <div scCard class="h-full hover:bg-muted/50">
            <div scCardHeader>
              <p scCardDescription>Users</p>
              <p scCardTitle class="text-2xl" data-testid="users">{{ o.users.total }}</p>
              <p scCardDescription>{{ o.users.lastSevenDays }} new in 7 days</p>
            </div>
          </div>
        </a>
        <a routerLink="jobs" [queryParams]="{ status: 'failed' }">
          <div scCard class="h-full hover:bg-muted/50">
            <div scCardHeader>
              <p scCardDescription>Failed jobs</p>
              <p scCardTitle class="text-2xl" [class.text-destructive]="o.jobs.failed">{{ o.jobs.failed }}</p>
              <p scCardDescription>{{ o.jobs.pending }} waiting, {{ o.jobs.done }} done</p>
            </div>
          </div>
        </a>
        <a routerLink="emails" [queryParams]="{ status: 'failed' }">
          <div scCard class="h-full hover:bg-muted/50">
            <div scCardHeader>
              <p scCardDescription>Emails not sent</p>
              <p scCardTitle class="text-2xl" [class.text-destructive]="o.emails.failed">{{ o.emails.failed }}</p>
              <p scCardDescription>{{ o.emails.pending }} waiting, {{ o.emails.done }} sent</p>
            </div>
          </div>
        </a>
        <a routerLink="files">
          <div scCard class="h-full hover:bg-muted/50">
            <div scCardHeader>
              <p scCardDescription>Files</p>
              <p scCardTitle class="text-2xl" data-testid="files">{{ o.files.total }}</p>
              <p scCardDescription>{{ size(o.files.bytes) }}</p>
            </div>
          </div>
        </a>
        <a routerLink="jobs">
          <div scCard class="h-full hover:bg-muted/50">
            <div scCardHeader>
              <p scCardDescription>Schedules</p>
              <p scCardTitle class="text-2xl">{{ o.schedules }}</p>
              <p scCardDescription>Jobs that run by themselves</p>
            </div>
          </div>
        </a>
      </div>
      <p class="text-sm text-muted-foreground">
        Unobase {{ o.framework.version }}, {{ o.projectMigration ? 'last migration V' + o.projectMigration : 'no migration yet' }}
      </p>
    }
  `,
  host: { class: 'contents' },
})
export class OverviewPage {
  protected readonly overview = resource({ loader: ({ abortSignal }) => adminApi.overview(abortSignal) });
  protected readonly size = size;
}
