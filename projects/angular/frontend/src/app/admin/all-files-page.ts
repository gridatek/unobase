import { DatePipe } from '@angular/common';
import { Component, resource } from '@angular/core';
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

/** Everyone's newest 100 files: what the database knows of them, not what is in them. */
@Component({
  selector: 'app-all-files-page',
  imports: [
    DatePipe,
    Problem,
    ScTable,
    ScTableBody,
    ScTableCell,
    ScTableContainer,
    ScTableHeader,
    ScTableHeaderCell,
    ScTableRow,
  ],
  template: `
    <h1 class="text-2xl font-semibold tracking-tight">All files</h1>
    <app-problem [text]="files.error()?.message" />
    @if (files.hasValue()) {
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
            @for (file of files.value(); track file.id) {
              <tr scTableRow>
                <td scTableCell>{{ file.name }}</td>
                <td scTableCell>{{ file.contentType }}</td>
                <td scTableCell>{{ size(file.size) }}</td>
                <td scTableCell>{{ file.ownerEmail }}</td>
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
    }
  `,
  host: { class: 'contents' },
})
export class AllFilesPage {
  protected readonly files = resource({ loader: () => adminApi.files() });
  protected readonly size = size;
}
