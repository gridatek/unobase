import { Component, input, model, output } from '@angular/core';
import {
  ScAlertDialog,
  ScAlertDialogAction,
  ScAlertDialogCancel,
  ScAlertDialogDescription,
  ScAlertDialogFooter,
  ScAlertDialogHeader,
  ScAlertDialogPortal,
  ScAlertDialogProvider,
  ScAlertDialogTitle,
} from '@semantic-components/ui';

/** Asks first, for what can't be undone or changes much. */
@Component({
  selector: 'app-confirm-dialog',
  imports: [
    ScAlertDialog,
    ScAlertDialogAction,
    ScAlertDialogCancel,
    ScAlertDialogDescription,
    ScAlertDialogFooter,
    ScAlertDialogHeader,
    ScAlertDialogPortal,
    ScAlertDialogProvider,
    ScAlertDialogTitle,
  ],
  template: `
    <div scAlertDialogProvider [(open)]="open">
      <ng-template scAlertDialogPortal>
        <div scAlertDialog>
          <div scAlertDialogHeader>
            <h2 scAlertDialogTitle>{{ heading() }}</h2>
            <p scAlertDialogDescription>{{ description() }}</p>
          </div>
          <div scAlertDialogFooter>
            <button scAlertDialogCancel>Cancel</button>
            <button scAlertDialogAction [variant]="variant()" (click)="confirmed.emit()">{{ confirm() }}</button>
          </div>
        </div>
      </ng-template>
    </div>
  `,
  // Closed, no room of its own, nor a gap around it.
  host: { class: 'absolute' },
})
export class ConfirmDialog {
  readonly open = model.required<boolean>();
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
  /** The text of the button that does it. */
  readonly confirm = input.required<string>();
  readonly variant = input<'default' | 'destructive'>('default');
  readonly confirmed = output<void>();
}
