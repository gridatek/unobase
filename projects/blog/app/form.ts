import { afterNextRender, ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

/** What was written, by the names of the fields. */
export type Written = Record<string, string>;

/** A form around its fields: `send` gets what was written, and the message of what it throws is shown. */
@Component({
  selector: 'app-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form (submit)="submit($event)">
      <ng-content />
      <button [disabled]="busy()">{{ button() }}</button>
      @if (problem()) {
        <p role="alert">{{ problem() }}</p>
      }
    </form>
  `,
})
export class Form {
  readonly button = input.required<string>();
  readonly send = input.required<(written: Written) => Promise<unknown>>();
  /** Until the browser has taken over the page, then while it is sent. */
  protected readonly busy = signal(true);
  protected readonly problem = signal('');

  constructor() {
    afterNextRender(() => this.busy.set(false));
  }

  protected async submit(event: Event) {
    event.preventDefault();
    const written = Object.fromEntries(new FormData(event.target as HTMLFormElement)) as Written;
    this.busy.set(true);
    try {
      await this.send()(written);
    } catch (error) {
      this.problem.set((error as Error).message);
      this.busy.set(false);
    }
  }
}
