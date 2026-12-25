import { Component, inject, signal } from '@angular/core';
import { email, form, FormField, FormRoot, minLength, required } from '@angular/forms/signals';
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
import { ProviderButtons } from './providers';

@Component({
  selector: 'app-signup-page',
  imports: [
    FormField,
    FormRoot,
    PasswordField,
    Problem,
    ProviderButtons,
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
        <h1 scCardTitle>Sign up</h1>
        <p scCardDescription>Already have an account? <a scLink routerLink="/login">Log in</a></p>
      </div>
      <form [formRoot]="signup">
        <div scCardBody scFieldGroup>
          <div scField>
            <label scLabel>Name</label>
            <input scInput autocomplete="name" [formField]="signup.name" />
            <div scFieldErrors></div>
          </div>
          <div scField>
            <label scLabel>Email</label>
            <input scInput type="email" autocomplete="email" [formField]="signup.email" />
            <div scFieldErrors></div>
          </div>
          <app-password-field [field]="signup.password" />
          <app-problem [text]="problem()" />
          <button scButton type="submit" [disabled]="signup().submitting()">Sign up</button>
          <app-provider-buttons />
        </div>
      </form>
    </div>
  `,
})
export class SignupPage {
  protected readonly problem = signal('');
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly model = signal({ name: '', email: '', password: '' });
  protected readonly signup = form(
    this.model,
    (path) => {
      required(path.name, { message: 'Your name is needed' });
      required(path.email, { message: 'Your email is needed' });
      email(path.email, { message: 'This is not an email address' });
      required(path.password, { message: 'A password is needed' });
      minLength(path.password, 8, { message: '8 characters at least' });
    },
    { submission: { action: () => this.send() } },
  );

  private async send(): Promise<void> {
    this.problem.set(refusal(await authClient.signUp.email({ ...this.model(), callbackURL: '/' })));
    if (this.problem()) return;
    await this.session.load();
    await this.router.navigateByUrl('/');
  }
}
