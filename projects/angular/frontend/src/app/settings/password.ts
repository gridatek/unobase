import { Component, inject, signal } from '@angular/core';
import { form, FormRoot, minLength, required } from '@angular/forms/signals';
import { ScButton, ScFieldGroup, ScToaster } from '@semantic-components/ui';

import { authClient, refusal } from '../clients';
import { PasswordField } from '../layout/password-field';
import { Problem } from '../layout/problem';
import { Session } from '../session';
import { Section } from './section';

@Component({
  selector: 'app-password',
  imports: [FormRoot, PasswordField, Problem, ScButton, ScFieldGroup, Section],
  template: `
    <app-section name="Password" description="A new one logs your other devices out.">
      <form [formRoot]="changing">
        <div scFieldGroup>
          <app-password-field
            label="Current password"
            autocomplete="current-password"
            [field]="changing.currentPassword"
          />
          <app-password-field label="New password" [field]="changing.newPassword" />
          <app-problem [text]="problem()" />
          <button scButton type="submit" class="self-start" [disabled]="changing().submitting()">
            Change the password
          </button>
        </div>
      </form>
    </app-section>
  `,
})
export class Password {
  protected readonly problem = signal('');
  private readonly session = inject(Session);
  private readonly toaster = inject(ScToaster);
  protected readonly changing = form(
    signal({ currentPassword: '', newPassword: '' }),
    (path) => {
      required(path.currentPassword, { message: 'Your current password is needed' });
      required(path.newPassword, { message: 'A password is needed' });
      minLength(path.newPassword, 8, { message: '8 characters at least' });
    },
    {
      submission: {
        action: async (field) => {
          this.problem.set(
            refusal(await authClient.changePassword({ ...field().value(), revokeOtherSessions: true })),
          );
          if (this.problem()) return;
          field().reset({ currentPassword: '', newPassword: '' });
          // This device goes on with a new session.
          await this.session.load();
          this.toaster.show({ variant: 'success', title: 'Your password is changed' });
        },
      },
    },
  );
}
