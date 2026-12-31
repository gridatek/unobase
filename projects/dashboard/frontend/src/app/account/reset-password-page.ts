import { Component, inject, input, signal } from '@angular/core';
import { form, FormRoot, minLength, required } from '@angular/forms/signals';
import { Router } from '@angular/router';
import {
  ScButton,
  ScCard,
  ScCardBody,
  ScCardHeader,
  ScCardTitle,
  ScFieldGroup,
} from '@semantic-components/ui';

import { authClient, refusal } from '../clients';
import { PasswordField } from '../layout/password-field';
import { Problem } from '../layout/problem';

/** Where the link of the "reset your password" email goes: `/reset-password?token=…`. */
@Component({
  selector: 'app-reset-password-page',
  imports: [
    FormRoot,
    PasswordField,
    Problem,
    ScButton,
    ScCard,
    ScCardBody,
    ScCardHeader,
    ScCardTitle,
    ScFieldGroup,
  ],
  template: `
    <div scCard>
      <div scCardHeader>
        <h1 scCardTitle>Choose a new password</h1>
      </div>
      <form [formRoot]="reset">
        <div scCardBody scFieldGroup>
          <app-password-field label="New password" [field]="reset.password" />
          <app-problem [text]="problem()" />
          <button scButton type="submit" [disabled]="reset().submitting()">Change the password</button>
        </div>
      </form>
    </div>
  `,
})
export class ResetPasswordPage {
  /** From the link. */
  readonly token = input<string>();
  protected readonly problem = signal('');
  private readonly router = inject(Router);
  private readonly model = signal({ password: '' });
  protected readonly reset = form(
    this.model,
    (path) => {
      required(path.password, { message: 'A password is needed' });
      minLength(path.password, 8, { message: '8 characters at least' });
    },
    { submission: { action: () => this.send() } },
  );

  private async send(): Promise<void> {
    const newPassword = this.model().password;
    this.problem.set(refusal(await authClient.resetPassword({ newPassword, token: this.token() })));
    if (!this.problem()) await this.router.navigateByUrl('/login');
  }
}
