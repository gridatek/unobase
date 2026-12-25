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

/** The newest 100 emails: each is a job (docs/features/email.md). */
@Component({
  selector: 'app-emails-page',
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
      <h1 class="text-2xl font-semibold tracking-tight">Emails</h1>
      <app-status-filter [(status)]="status" />
    </div>
    <app-problem [text]="list.error()?.message" />
    @if (emails(); as emails) {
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
            @for (email of emails; track email.id) {
              <tr scTableRow>
                <td scTableCell>{{ email.payload.to }}</td>
                <td scTableCell>{{ email.payload.subject }}</td>
                <td scTableCell><app-job-state [job]="email" (retried)="list.reload()" /></td>
                <td scTableCell>{{ email.createdAt | date: 'medium' }}</td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="4" class="h-24 text-center text-muted-foreground">No emails</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class EmailsPage {
  protected readonly status = signal('');
  protected readonly list = resource({ params: () => this.status(), loader: ({ params }) => adminApi.emails(params) });
  protected readonly emails = latest(this.list);
}
