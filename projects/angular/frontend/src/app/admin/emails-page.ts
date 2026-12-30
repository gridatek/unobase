import { DatePipe } from '@angular/common';
import { Component, input, linkedSignal, resource, signal } from '@angular/core';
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
import { Older, Search } from './list-parts';

/** The emails: each is a job (docs/features/email.md). */
@Component({
  selector: 'app-emails-page',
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
    Search,
    StatusFilter,
  ],
  template: `
    <div class="flex flex-wrap items-center gap-2">
      <h1 class="me-auto text-2xl font-semibold tracking-tight">Emails</h1>
      @if (status() === 'failed' && list.hasValue() && list.value().jobs.length) {
        <app-retry-all
          description="{{ to() ? 'Those to ' + to() : 'All of them' }}, but those whose link or code is over."
          [action]="retryAll"
          (done)="reload()"
        />
      }
      <app-status-filter [status]="status()" />
    </div>
    <app-search label="Search by address" [(text)]="to" />
    <app-problem [text]="list.error()?.message" />
    @if (found(); as found) {
      <div scTableContainer>
        <table scTable>
          <thead scTableHeader>
            <tr scTableRow>
              <th scTableHeaderCell>To</th>
              <th scTableHeaderCell>Subject</th>
              <th scTableHeaderCell>State</th>
              <th scTableHeaderCell>Made</th>
            </tr>
          </thead>
          <tbody scTableBody>
            @for (job of found.jobs; track job.id) {
              <tr scTableRow>
                <td scTableCell>{{ job.email.to }}</td>
                <td scTableCell>{{ job.email.subject }}</td>
                <td scTableCell><app-job-state [job]="job" (retried)="reload()" /></td>
                <td scTableCell>{{ job.createdAt | date: 'medium' }}</td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="4" class="h-24 text-center text-muted-foreground">No emails</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <app-older [page]="found" [(before)]="before" (again)="list.reload()" />
    }
  `,
  host: { class: 'contents' },
})
export class EmailsPage {
  /** The address's `?status=`. */
  readonly status = input('', { transform: (status?: string) => status ?? '' });
  protected readonly to = signal('');
  /** The newest again with another filter. */
  protected readonly before = linkedSignal<unknown, string>({
    source: () => [this.status(), this.to()],
    computation: () => '',
  });
  protected readonly list = resource({
    params: () => ({ status: this.status(), to: this.to(), before: this.before() }),
    loader: ({ params, abortSignal }) => adminApi.emails(params, abortSignal),
  });
  protected readonly found = latest(this.list);
  protected readonly reload = () => reloadShown(this.list, this.found(), this.before);
  protected readonly retryAll = () => adminApi.retryEmails(this.to());
}
