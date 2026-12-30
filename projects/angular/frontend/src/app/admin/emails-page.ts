import { DatePipe } from '@angular/common';
import { Component, input, signal } from '@angular/core';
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
import { adminApi } from './admin-api';
import { JobState, RetryAll, StatusFilter } from './job-parts';
import { Older, pages, Search } from './list-parts';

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
      @if (status() === 'failed' && list.current() && list.shown()?.jobs?.length) {
        <app-retry-all
          description="{{ to() ? 'Those to ' + to() : 'All of them' }}, but those whose link or code is over."
          [action]="retryAll"
          (done)="list.reload()"
        />
      }
      <app-status-filter [status]="status()" />
    </div>
    <app-search label="Search by address" [(text)]="to" />
    <app-problem [text]="list.error()?.message" />
    @if (list.shown(); as found) {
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
                <td scTableCell><app-job-state [job]="job" (retried)="list.reload()" /></td>
                <td scTableCell>{{ job.createdAt | date: 'medium' }}</td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="4" class="h-24 text-center text-muted-foreground">{{ found.before ? 'No older emails' : 'No emails' }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <app-older [list]="list" />
    }
  `,
  host: { class: 'contents' },
})
export class EmailsPage {
  /** The address's `?status=`. */
  readonly status = input('', { transform: (status?: string) => status ?? '' });
  protected readonly to = signal('');
  protected readonly list = pages(() => ({ status: this.status(), to: this.to() }), adminApi.emails);
  protected readonly retryAll = () => adminApi.retryEmails(this.to());
}
