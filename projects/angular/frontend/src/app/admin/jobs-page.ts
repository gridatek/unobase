import { DatePipe } from '@angular/common';
import { Component, input, linkedSignal, resource } from '@angular/core';
import {
  ScTable,
  ScTableBody,
  ScTableCell,
  ScTableContainer,
  ScTableHeader,
  ScTableHeaderCell,
  ScTableRow,
} from '@semantic-components/ui';

import { Problem } from '../layout/problem';
import { adminApi, latest, reloadShown } from './admin-api';
import { JobState, RetryAll, StatusFilter } from './job-parts';
import { Older } from './list-parts';

/** The background jobs, and those that run by themselves (docs/features/jobs.md). */
@Component({
  selector: 'app-jobs-page',
  imports: [
    DatePipe,
    JobState,
    Older,
    Problem,
    RetryAll,
    ScTable,
    ScTableBody,
    ScTableCell,
    ScTableContainer,
    ScTableHeader,
    ScTableHeaderCell,
    ScTableRow,
    StatusFilter,
  ],
  template: `
    <div class="flex flex-wrap items-center gap-2">
      <h1 class="me-auto text-2xl font-semibold tracking-tight">Jobs</h1>
      @if (status() === 'failed' && list.hasValue() && list.value().jobs.length) {
        <app-retry-all description="Each starts again, now, with all its tries." [action]="retryAll" (done)="reload()" />
      }
      <app-status-filter [status]="status()" />
    </div>
    <app-problem [text]="list.error()?.message" />
    @if (found(); as found) {
      <div scTableContainer>
        <table scTable>
          <thead scTableHeader>
            <tr scTableRow>
              <th scTableHeaderCell>Job</th>
              <th scTableHeaderCell>State</th>
              <th scTableHeaderCell>Runs at</th>
            </tr>
          </thead>
          <tbody scTableBody>
            @for (job of found.jobs; track job.id) {
              <tr scTableRow>
                <td scTableCell>
                  <code>{{ job.kind }}</code>
                </td>
                <td scTableCell><app-job-state [job]="job" (retried)="reload()" /></td>
                <td scTableCell>{{ job.runAt | date: 'medium' }}</td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="3" class="h-24 text-center text-muted-foreground">No jobs</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <app-older [page]="found" [(before)]="before" (again)="list.reload()" />
    }
    <h2 class="text-lg font-semibold">Schedules</h2>
    <app-problem [text]="schedules.error()?.message" />
    @if (schedules.hasValue()) {
      <div scTableContainer>
        <table scTable>
          <thead scTableHeader>
            <tr scTableRow>
              <th scTableHeaderCell>Job</th>
              <th scTableHeaderCell>Cron, in UTC</th>
              <th scTableHeaderCell>Next run</th>
              <th scTableHeaderCell>Last run</th>
            </tr>
          </thead>
          <tbody scTableBody>
            @for (schedule of schedules.value(); track schedule.name) {
              <tr scTableRow>
                <td scTableCell>
                  <code>{{ schedule.kind }}</code>
                </td>
                <td scTableCell>
                  <code>{{ schedule.cron }}</code>
                </td>
                <td scTableCell>{{ schedule.nextRunAt | date: 'medium' }}</td>
                <td scTableCell>{{ (schedule.lastRunAt | date: 'medium') ?? 'Never' }}</td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="4" class="h-24 text-center text-muted-foreground">No schedules</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class JobsPage {
  /** The address's `?status=`. */
  readonly status = input('', { transform: (status?: string) => status ?? '' });
  /** The newest again with another filter. */
  protected readonly before = linkedSignal<string, string>({ source: this.status, computation: () => '' });
  protected readonly list = resource({
    params: () => ({ status: this.status(), before: this.before() }),
    loader: ({ params, abortSignal }) => adminApi.jobs(params, abortSignal),
  });
  protected readonly found = latest(this.list);
  protected readonly reload = () => reloadShown(this.list, this.found(), this.before);
  protected readonly retryAll = adminApi.retryJobs;
  protected readonly schedules = resource({ loader: ({ abortSignal }) => adminApi.schedules(abortSignal) });
}
