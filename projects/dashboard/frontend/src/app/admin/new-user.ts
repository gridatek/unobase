import { Component, inject, output, signal } from '@angular/core';
import { email, form, FormField, FormRoot, required } from '@angular/forms/signals';
import {
  ScButton,
  ScDialog,
  ScDialogDescription,
  ScDialogFooter,
  ScDialogHeader,
  ScDialogPortal,
  ScDialogProvider,
  ScDialogTitle,
  ScDialogTrigger,
  ScField,
  ScFieldErrors,
  ScFieldGroup,
  ScInput,
  ScLabel,
  ScToaster,
} from '@semantic-components/ui';

import { authClient, refusal } from '../clients';
import { PasswordField } from '../layout/password-field';
import { Problem } from '../layout/problem';

/** The button and the dialog that make an account for someone. */
@Component({
  selector: 'app-new-user',
  imports: [
    FormField,
    FormRoot,
    PasswordField,
    Problem,
    ScButton,
    ScDialog,
    ScDialogDescription,
    ScDialogFooter,
    ScDialogHeader,
    ScDialogPortal,
    ScDialogProvider,
    ScDialogTitle,
    ScDialogTrigger,
    ScField,
    ScFieldErrors,
    ScFieldGroup,
    ScInput,
    ScLabel,
  ],
  template: `
    <div scDialogProvider [(open)]="open">
      <button scButton scDialogTrigger>New user</button>
      <ng-template scDialogPortal>
        <div scDialog>
          <div scDialogHeader>
            <h2 scDialogTitle>New user</h2>
            <p scDialogDescription>Without a password, they choose theirs with "Forgot password?".</p>
          </div>
          <form id="new-user" [formRoot]="creating">
            <div scFieldGroup>
              <div scField>
                <label scLabel>Name</label>
                <input scInput autocomplete="off" [formField]="creating.name" />
                <div scFieldErrors></div>
              </div>
              <div scField>
                <label scLabel>Email</label>
                <input scInput type="email" autocomplete="off" [formField]="creating.email" />
                <div scFieldErrors></div>
              </div>
              <app-password-field [field]="creating.password" />
              <app-problem [text]="problem()" />
            </div>
          </form>
          <div scDialogFooter>
            <button scButton type="submit" form="new-user" [disabled]="creating().submitting()">Create</button>
          </div>
        </div>
      </ng-template>
    </div>
  `,
})
export class NewUser {
  readonly created = output<void>();
  protected readonly open = signal(false);
  protected readonly problem = signal('');
  private readonly toaster = inject(ScToaster);
  private readonly model = signal({ name: '', email: '', password: '' });
  protected readonly creating = form(
    this.model,
    (path) => {
      required(path.name, { message: 'A name is needed' });
      required(path.email, { message: 'An email is needed' });
      email(path.email, { message: 'This is not an email address' });
    },
    { submission: { action: () => this.create() } },
  );

  private async create(): Promise<void> {
    const { password, ...user } = this.model();
    this.problem.set(refusal(await authClient.admin.createUser({ ...user, password: password || undefined })));
    if (this.problem()) return;
    this.toaster.show({ variant: 'success', title: `${user.email} is created` });
    this.open.set(false);
    this.creating().reset({ name: '', email: '', password: '' });
    this.created.emit();
  }
}
