import { Component, input, model } from '@angular/core';
import { debounce, form, FormField } from '@angular/forms/signals';
import { ScButton, ScInput } from '@semantic-components/ui';

/** The box that searches a list. */
@Component({
  selector: 'app-search',
  imports: [FormField, ScInput],
  template: `
    <input scInput type="search" [attr.aria-label]="label()" [attr.placeholder]="label()" [formField]="typed" />
  `,
  host: { class: 'block max-w-sm' },
})
export class Search {
  readonly label = input.required<string>();
  /** What is typed, once it pauses. */
  readonly text = model.required<string>();
  protected readonly typed = form(this.text, (path) => debounce(path, 250));
}

/** From the newest 100 rows of a list to the older ones, and back. */
@Component({
  selector: 'app-older',
  imports: [ScButton],
  template: `
    <span>The newest first, 100 at a time</span>
    <button scButton size="sm" variant="outline" [disabled]="!before()" (click)="before.set('')">Newest</button>
    <button scButton size="sm" variant="outline" [disabled]="!older()" (click)="before.set(older() ?? '')">Older</button>
  `,
  host: { class: 'flex items-center justify-end gap-2 text-sm text-muted-foreground' },
})
export class Older {
  /** Where the page starts (empty: the newest). */
  readonly before = model.required<string>();
  /** Where the next one does; null: this is the last. */
  readonly older = input.required<string | null>();
}
