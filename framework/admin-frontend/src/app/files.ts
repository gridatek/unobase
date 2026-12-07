import { Component, inject, signal } from '@angular/core';

import { AdminApi, bytes, StoredFile, when } from './admin-api';

/** The stored files: what the database knows, not their content. */
@Component({
  selector: 'app-files',
  template: `
    @if (error()) {
      <p class="bad">{{ error() }}</p>
    } @else if (files().length === 0) {
      <p class="muted">No files.</p>
    } @else {
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Type</th>
            <th>Size</th>
            <th>Owner</th>
            <th>Uploaded</th>
          </tr>
        </thead>
        <tbody>
          @for (file of files(); track file.id) {
            <tr>
              <td>{{ file.name }}</td>
              <td>{{ file.content_type }}</td>
              <td>{{ bytes(file.size) }}</td>
              <td>{{ file.owner_email }}</td>
              <td>{{ when(file.created_at) }}</td>
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class FilesPage {
  protected readonly files = signal<StoredFile[]>([]);
  protected readonly error = signal('');
  protected readonly bytes = bytes;
  protected readonly when = when;

  constructor() {
    inject(AdminApi)
      .files()
      .then((files) => this.files.set(files))
      .catch((e: Error) => this.error.set(e.message));
  }
}
