import { Component, input, model, output } from '@angular/core';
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
    <button scButton size="sm" variant="outline" [disabled]="!page().before" (click)="show('')">Newest</button>
    <button scButton size="sm" variant="outline" [disabled]="!page().older" (click)="show(page().older ?? '')">Older</button>
  `,
  host: { class: 'flex items-center justify-end gap-2 text-sm text-muted-foreground' },
})
export class Older {
  /** The page shown: where it starts (empty: the newest), and where the next one does (null: this is the last). */
  readonly page = input.required<{ before: string; older: string | null }>();
  /** Where the page asked for starts: the one shown, once it has come. */
  readonly before = model.required<string>();
  /** Asked for already, and not shown: it failed. To load again. */
  readonly again = output();

  protected show(before: string): void {
    if (before === this.before()) this.again.emit();
    else this.before.set(before);
  }
}
