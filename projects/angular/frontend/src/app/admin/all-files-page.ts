import { DatePipe } from '@angular/common';
import { Component, signal } from '@angular/core';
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
import { adminApi } from './admin-api';
import { Older, pages, Search } from './list-parts';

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
    @if (list.shown(); as found) {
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
                <td scTableCell colspan="5" class="h-24 text-center text-muted-foreground">{{ found.before ? 'No older files' : 'No files' }}</td>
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
export class AllFilesPage {
  protected readonly owner = signal('');
  protected readonly list = pages(() => ({ owner: this.owner() }), adminApi.files);
  protected readonly size = size;
}
