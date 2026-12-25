import { Component, inject, input, signal } from '@angular/core';
import { email, form, FormField, FormRoot, required } from '@angular/forms/signals';
import { Router, RouterLink } from '@angular/router';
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
import { PasswordField } from '../layout/password-field';
import { Problem } from '../layout/problem';
import { Session } from '../session';

@Component({
  selector: 'app-login-page',
  imports: [
    FormField,
    FormRoot,
    PasswordField,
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
        <h1 scCardTitle>Log in</h1>
        <p scCardDescription>No account yet? <a scLink routerLink="/signup">Create an account</a></p>
      </div>
      <form [formRoot]="login">
        <div scCardBody scFieldGroup>
          <div scField>
            <label scLabel>Email</label>
            <input scInput type="email" autocomplete="email" [formField]="login.email" />
            <div scFieldErrors></div>
          </div>
          <app-password-field [field]="login.password" autocomplete="current-password" />
          <app-problem [text]="problem()" />
          <button scButton type="submit" [disabled]="login().submitting()">Log in</button>
          <a scLink class="self-center text-sm" routerLink="/forgot-password">Forgot password?</a>
        </div>
      </form>
    </div>
  `,
})
export class LoginPage {
  /** From the address: the page that asked for a login (session.ts). */
  readonly returnTo = input<string>();
  protected readonly problem = signal('');
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly model = signal({ email: '', password: '' });
  protected readonly login = form(
    this.model,
    (path) => {
      required(path.email, { message: 'Your email is needed' });
      email(path.email, { message: 'This is not an email address' });
      required(path.password, { message: 'Your password is needed' });
    },
    { submission: { action: () => this.send() } },
  );

  private async send(): Promise<void> {
    this.problem.set(refusal(await authClient.signIn.email(this.model())));
    if (this.problem()) return;
    await this.session.load();
    await this.router.navigateByUrl(this.returnTo() ?? '/');
  }
}
