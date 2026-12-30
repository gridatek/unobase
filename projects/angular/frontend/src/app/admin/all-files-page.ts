import { DatePipe } from '@angular/common';
import { Component, linkedSignal, resource, signal } from '@angular/core';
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
import { size } from '../sizes';
import { adminApi, latest } from './admin-api';
import { Older, Search } from './list-parts';

/** Everyone's files: what the database knows of them, not what is in them. */
@Component({
  selector: 'app-all-files-page',
  imports: [
    DatePipe,
    Older,
    Problem,
    ScTable,
    ScTableBody,
    ScTableCell,
    ScTableContainer,
    ScTableHeader,
    ScTableHeaderCell,
    ScTableRow,
    Search,
  ],
  template: `
    <h1 class="text-2xl font-semibold tracking-tight">All files</h1>
    <app-search label="Search by owner's address" [(text)]="owner" />
    <app-problem [text]="list.error()?.message" />
    @if (found(); as found) {
      <div scTableContainer>
        <table scTable>
          <thead scTableHeader>
            <tr scTableRow>
              <th scTableHeaderCell>Name</th>
              <th scTableHeaderCell>Type</th>
              <th scTableHeaderCell>Size</th>
              <th scTableHeaderCell>Owner</th>
              <th scTableHeaderCell>Uploaded</th>
            </tr>
          </thead>
          <tbody scTableBody>
            @for (file of found.files; track file.id) {
              <tr scTableRow>
                <td scTableCell>{{ file.name }}</td>
                <td scTableCell>{{ file.contentType }}</td>
                <td scTableCell>{{ size(file.size) }}</td>
                <td scTableCell>{{ file.ownerEmail ?? 'Application' }}</td>
                <td scTableCell>{{ file.createdAt | date: 'medium' }}</td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="5" class="h-24 text-center text-muted-foreground">No files</td>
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
export class AllFilesPage {
  protected readonly owner = signal('');
  /** The newest again with another search. */
  protected readonly before = linkedSignal<string, string>({ source: this.owner, computation: () => '' });
  protected readonly list = resource({
    params: () => ({ owner: this.owner(), before: this.before() }),
    loader: ({ params, abortSignal }) => adminApi.files(params, abortSignal),
  });
  protected readonly found = latest(this.list);
  protected readonly size = size;
}
