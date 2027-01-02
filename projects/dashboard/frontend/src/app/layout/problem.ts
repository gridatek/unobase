import { Component, input } from '@angular/core';
import { ScAlert, ScAlertDescription } from '@semantic-components/ui';
import { SiCircleExclamationPointIcon } from '@semantic-icons/lucide-icons';

/** Why the backend refused, when it did. */
@Component({
  selector: 'app-problem',
  imports: [ScAlert, ScAlertDescription, SiCircleExclamationPointIcon],
  template: `
    @if (text()) {
      <div scAlert variant="destructive" role="alert">
        <svg siCircleExclamationPointIcon></svg>
        <div scAlertDescription>{{ text() }}</div>
      </div>
    }
  `,
  // Without a problem, no room of its own.
  host: { class: 'contents' },
})
export class Problem {
  readonly text = input.required<string | undefined>();
}
