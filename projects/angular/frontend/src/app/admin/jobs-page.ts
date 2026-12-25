import { DatePipe } from '@angular/common';
import { Component, resource, signal } from '@angular/core';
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
import { adminApi, latest } from './admin-api';
import { JobState, StatusFilter } from './job-parts';

/** The newest 100 background jobs, and those that run by themselves (docs/features/jobs.md). */
@Component({
  selector: 'app-jobs-page',
  imports: [
    DatePipe,
    JobState,
    Problem,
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
    <div class="flex items-center justify-between">
      <h1 class="text-2xl font-semibold tracking-tight">Jobs</h1>
      <app-status-filter [(status)]="status" />
    </div>
    <app-problem [text]="list.error()?.message" />
    @if (jobs(); as jobs) {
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
            @for (job of jobs; track job.id) {
              <tr scTableRow>
                <td scTableCell>
                  <code>{{ job.kind }}</code>
                </td>
                <td scTableCell><app-job-state [job]="job" (retried)="list.reload()" /></td>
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
  protected readonly status = signal('');
  protected readonly list = resource({ params: () => this.status(), loader: ({ params }) => adminApi.jobs(params) });
  protected readonly jobs = latest(this.list);
  protected readonly schedules = resource({ loader: () => adminApi.schedules() });
}
