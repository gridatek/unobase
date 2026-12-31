import { Component, resource, signal } from '@angular/core';
import { form, FormField, FormRoot, required } from '@angular/forms/signals';
import {
  ScButton,
  ScEmpty,
  ScEmptyDescription,
  ScEmptyHeader,
  ScEmptyTitle,
  ScInput,
  ScItem,
  ScItemBody,
} from '@semantic-components/ui';

import { unobase } from './clients';
import { Problem } from './layout/problem';

/** The user's notes: SQL functions of unobase/db, run as the user Better Auth logged in. */
@Component({
  selector: 'app-notes-page',
  imports: [
    FormField,
    FormRoot,
    Problem,
    ScButton,
    ScEmpty,
    ScEmptyDescription,
    ScEmptyHeader,
    ScEmptyTitle,
    ScInput,
    ScItem,
    ScItemBody,
  ],
  template: `
    <h1 class="text-2xl font-semibold tracking-tight">Notes</h1>
    <form class="flex gap-2" [formRoot]="adding">
      <input scInput aria-label="New note" placeholder="New note" [formField]="adding.note" />
      <button scButton type="submit" [disabled]="adding().submitting()">Add</button>
    </form>
    <app-problem [text]="problem() || notes.error()?.message" />
    @if (notes.hasValue()) {
      @if (notes.value().length) {
        <ul class="flex flex-col gap-2" data-testid="notes">
          @for (note of notes.value(); track note.id) {
            <li>
              <div scItem variant="outline">
                <div scItemBody>{{ note.note }}</div>
              </div>
            </li>
          }
        </ul>
      } @else {
        <div scEmpty class="border">
          <div scEmptyHeader>
            <h2 scEmptyTitle>No notes yet</h2>
            <div scEmptyDescription>Only you see yours: the database's own policies say so.</div>
          </div>
        </div>
      }
    }
  `,
  host: { class: 'contents' },
})
export class NotesPage {
  protected readonly notes = resource({ loader: () => unobase.rpc('my_notes', {}) });
  protected readonly problem = signal('');
  private readonly model = signal({ note: '' });
  protected readonly adding = form(this.model, (path) => required(path.note), {
    submission: { action: () => this.add() },
  });

  private async add(): Promise<void> {
    try {
      const draft = this.model();
      await unobase.rpc('add_note', draft);
      this.problem.set('');
      if (this.model() === draft) this.model.set({ note: '' });
      this.notes.reload();
    } catch (e) {
      this.problem.set((e as Error).message);
    }
  }
}
