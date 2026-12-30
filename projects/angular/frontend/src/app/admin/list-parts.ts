import { Component, computed, input, linkedSignal, model, resource, type Signal } from '@angular/core';
import { debounce, form, FormField } from '@angular/forms/signals';
import { ScButton, ScInput } from '@semantic-components/ui';

import { latest } from './admin-api';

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

/** A page of a list, with what was asked for: where it starts (empty: the newest) and its filter. */
type Shown<F, P> = P & { filter: F; before: string };

/**
 * A list, 100 rows at a time. The page shown stays until another has come, also when that one fails. Another filter
 * starts from the newest.
 */
export function pages<F extends Record<string, string>, P extends { older: string | null }>(
  filter: () => F,
  load: (asked: F & { before: string }, signal: AbortSignal) => Promise<P>,
) {
  const chosen = computed(filter);
  // A new object each time: the same page is read again too, instead of the answer still on its way.
  const asked = linkedSignal(() => ({ filter: chosen(), before: '' }));
  const list = resource({
    params: () => asked(),
    loader: async ({ params, abortSignal }): Promise<Shown<F, P>> => ({
      ...(await load({ ...params.filter, before: params.before }, abortSignal)),
      ...params,
    }),
  });
  const shown = latest(list);
  /** Whether the page shown has the filter chosen: not while the first one with it is read, nor if that fails. */
  const current = computed(() => shown()?.filter === chosen());
  /** A place in the page shown is none in the list of another filter: that one starts from the newest. */
  const show = (before: string) => asked.set({ filter: chosen(), before: current() ? before : '' });
  return {
    shown,
    current,
    error: list.error,
    show,
    /** After a change to a row: the page shown again, or the one on its way; not one that failed. */
    reload: () => (list.error() ? show(shown()?.before ?? '') : asked.update((same) => ({ ...same }))),
  };
}

/** From the newest 100 rows of a list to the older ones, and back; the newest again when a page failed. */
@Component({
  selector: 'app-older',
  imports: [ScButton],
  template: `
    <span>The newest first, 100 at a time</span>
    <button
      scButton
      size="sm"
      variant="outline"
      [disabled]="!list().shown()?.before && !list().error()"
      (click)="list().show('')"
    >
      Newest
    </button>
    <button
      scButton
      size="sm"
      variant="outline"
      [disabled]="!list().shown()?.older"
      (click)="list().show(list().shown()?.older ?? '')"
    >
      Older
    </button>
  `,
  host: { class: 'flex items-center justify-end gap-2 text-sm text-muted-foreground' },
})
export class Older {
  readonly list = input.required<{
    shown: Signal<{ before: string; older: string | null } | undefined>;
    error: Signal<Error | undefined>;
    show: (before: string) => void;
  }>();
}
