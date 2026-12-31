import { Component, signal } from '@angular/core';
import { email, form, FormField, FormRoot, required } from '@angular/forms/signals';
import { RouterLink } from '@angular/router';
import {
  ScButton,
  ScCard,
  ScCardBody,
  ScCardDescription,
  ScCardHeader,
  ScCardTitle,
  ScField,
  ScFieldErrors,
  ScFieldGroup,
  ScInput,
  ScLabel,
  ScLink,
} from '@semantic-components/ui';

import { authClient, refusal } from '../clients';
import { Problem } from '../layout/problem';

@Component({
  selector: 'app-forgot-password-page',
  imports: [
    FormField,
    FormRoot,
    Problem,
    RouterLink,
    ScButton,
    ScCard,
    ScCardBody,
    ScCardDescription,
    ScCardHeader,
    ScCardTitle,
    ScField,
    ScFieldErrors,
    ScFieldGroup,
    ScInput,
    ScLabel,
    ScLink,
  ],
  template: `
    <div scCard>
      <div scCardHeader>
        <h1 scCardTitle>Forgot password</h1>
        <p scCardDescription>We email you a link to choose a new one.</p>
      </div>
      <form [formRoot]="forgot">
        <div scCardBody scFieldGroup>
          <div scField>
            <label scLabel>Email</label>
            <input scInput type="email" autocomplete="email" [formField]="forgot.email" />
            <div scFieldErrors></div>
          </div>
          <app-problem [text]="problem()" />
          @if (sentTo()) {
            <p role="status">If {{ sentTo() }} has an account, the link is in its inbox.</p>
          }
          <button scButton type="submit" [disabled]="forgot().submitting()">Send the link</button>
          <a scLink class="self-center text-sm" routerLink="/login">Back to the login</a>
        </div>
      </form>
    </div>
  `,
})
export class ForgotPasswordPage {
  protected readonly problem = signal('');
  protected readonly sentTo = signal('');
  private readonly model = signal({ email: '' });
  protected readonly forgot = form(
    this.model,
    (path) => {
      required(path.email, { message: 'Your email is needed' });
      email(path.email, { message: 'This is not an email address' });
    },
    { submission: { action: () => this.send() } },
  );

  private async send(): Promise<void> {
    const { email } = this.model();
    this.problem.set(refusal(await authClient.requestPasswordReset({ email })));
    // The same answer without an account: the page can't tell either.
    this.sentTo.set(this.problem() ? '' : email);
  }
}
