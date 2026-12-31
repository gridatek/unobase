import { Component, computed, signal } from '@angular/core';
import {
  ScButton,
  ScFileInput,
  ScFileInputTrigger,
  ScTable,
  ScTableBody,
  ScTableCell,
  ScTableContainer,
  ScTableHeader,
  ScTableHeaderCell,
  ScTableRow,
} from '@semantic-components/ui';
import { SiDownloadIcon, SiTrashIcon, SiUploadIcon } from '@semantic-icons/lucide-icons';
import type { StoredFile } from '@unobase/client';

import { Older, pages } from './admin/list-parts';
import { unobase } from './clients';
import { Problem } from './layout/problem';
import { size } from './sizes';

/** The user's files (docs/features/storage.md): private, theirs only. */
@Component({
  selector: 'app-files-page',
  imports: [
    Older,
    Problem,
    ScButton,
    ScFileInput,
    ScFileInputTrigger,
    ScTable,
    ScTableBody,
    ScTableCell,
    ScTableContainer,
    ScTableHeader,
    ScTableHeaderCell,
    ScTableRow,
    SiDownloadIcon,
    SiTrashIcon,
    SiUploadIcon,
  ],
  template: `
    <div class="flex items-center justify-between">
      <h1 class="text-2xl font-semibold tracking-tight">Files</h1>
      <div scFileInput [value]="[]" (valueChange)="upload($event)">
        <button scFileInputTrigger><svg siUploadIcon></svg> Upload a file</button>
      </div>
    </div>
    <app-problem [text]="problem() || list.error()?.message" />
    @if (list.shown(); as found) {
      <div scTableContainer>
        <table scTable>
          <thead scTableHeader>
            <tr scTableRow>
              <th scTableHeaderCell>Name</th>
              <th scTableHeaderCell>Size</th>
              <th scTableHeaderCell><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody scTableBody>
            @for (file of files(); track file.id) {
              <tr scTableRow>
                <td scTableCell>{{ file.name }}</td>
                <td scTableCell>{{ size(file.size) }}</td>
                <td scTableCell class="text-end">
                  <button
                    scButton
                    variant="ghost"
                    size="icon"
                    [attr.aria-label]="'Download ' + file.name"
                    (click)="download(file)"
                  >
                    <svg siDownloadIcon></svg>
                  </button>
                  <button
                    scButton
                    variant="ghost"
                    size="icon"
                    [attr.aria-label]="'Delete ' + file.name"
                    (click)="remove(file)"
                  >
                    <svg siTrashIcon></svg>
                  </button>
                </td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="3" class="h-24 text-center text-muted-foreground">{{ found.before ? 'No older files' : 'No files yet' }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      @if (found.before || found.older || list.error()) {
        <app-older [list]="list" />
      }
    }
  `,
  host: { class: 'contents' },
})
export class FilesPage {
  protected readonly list = pages(() => ({}), (asked, signal) => unobase.storage.list({ ...asked, signal }));
  /** Gone from the page at once: reading it again may fail. */
  private readonly deleted = signal<readonly string[]>([]);
  protected readonly files = computed(() => this.list.shown()?.files.filter(({ id }) => !this.deleted().includes(id)) ?? []);
  protected readonly problem = signal('');
  protected readonly size = size;

  protected upload([file]: File[]): Promise<void> {
    if (!file) return Promise.resolve();
    return this.run(async () => {
      await unobase.storage.upload(file);
      this.list.show('');
    });
  }

  protected remove(file: StoredFile): Promise<void> {
    return this.run(async () => {
      await unobase.storage.delete(file.id);
      this.deleted.update((ids) => [...ids, file.id]);
      this.list.reload();
    });
  }

  /** Read with the session, then given to the browser: a link alone would not say who asks from another site. */
  protected async download(file: StoredFile): Promise<void> {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await unobase.storage.download(file.id));
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  private async run(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
      this.problem.set('');
    } catch (e) {
      this.problem.set((e as Error).message);
    }
  }
}
