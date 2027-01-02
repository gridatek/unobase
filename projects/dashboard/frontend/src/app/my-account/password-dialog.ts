import { Component, input, signal } from '@angular/core';
import { form, FormRoot, required } from '@angular/forms/signals';
import {
  ScButton,
  ScDialog,
  ScDialogClose,
  ScDialogDescription,
  ScDialogFooter,
  ScDialogHeader,
  ScDialogPortal,
  ScDialogProvider,
  ScDialogTitle,
  ScDialogTrigger,
  ScFieldGroup,
} from '@semantic-components/ui';

import { PasswordField } from '../layout/password-field';
import { Problem } from '../layout/problem';

/** A button whose action needs the user's password, asked in a dialog: it closes once the action is done. */
@Component({
  selector: 'app-password-dialog',
  imports: [
    FormRoot,
    PasswordField,
    Problem,
    ScButton,
    ScDialog,
    ScDialogClose,
    ScDialogDescription,
    ScDialogFooter,
    ScDialogHeader,
    ScDialogPortal,
    ScDialogProvider,
    ScDialogTitle,
    ScDialogTrigger,
    ScFieldGroup,
  ],
  template: `
    <div scDialogProvider [open]="open()" (openChange)="show($event)">
      <button scButton scDialogTrigger [variant]="variant()">{{ label() }}</button>
      <ng-template scDialogPortal>
        <div scDialog>
          <div scDialogHeader>
            <h2 scDialogTitle>{{ heading() }}</h2>
            <p scDialogDescription>{{ description() }}</p>
          </div>
          <form id="password-dialog" [formRoot]="asking">
            <div scFieldGroup>
              <app-password-field label="Your password" autocomplete="current-password" [field]="asking.password" />
              <app-problem [text]="problem()" />
            </div>
          </form>
          <div scDialogFooter>
            <button scDialogClose variant="outline" size="default">Cancel</button>
            <button
              scButton
              type="submit"
              form="password-dialog"
              [variant]="variant() === 'destructive' ? 'destructive' : 'default'"
              [disabled]="asking().submitting()"
            >
              {{ confirm() }}
            </button>
          </div>
        </div>
      </ng-template>
    </div>
  `,
})
export class PasswordDialog {
  /** The button's text. */
  readonly label = input.required<string>();
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
  readonly confirm = input('Continue');
  readonly variant = input<'default' | 'outline' | 'destructive'>('outline');
  /** Why it was refused, or empty (`refusal`). */
  readonly action = input.required<(password: string) => Promise<string>>();
  protected readonly open = signal(false);
  protected readonly problem = signal('');
  protected readonly asking = form(
    signal({ password: '' }),
    (path) => required(path.password, { message: 'Your password is needed' }),
    {
      submission: {
        action: async (field) => {
          this.problem.set(await this.action()(field().value().password));
          if (!this.problem()) this.show(false);
        },
      },
    },
  );

  /** Never a password left in it. */
  protected show(open: boolean): void {
    this.open.set(open);
    this.problem.set('');
    this.asking().reset({ password: '' });
  }
}
