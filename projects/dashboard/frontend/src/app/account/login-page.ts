import { Component, inject, input, linkedSignal, signal } from '@angular/core';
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
import { environment } from '../environments';
import { PasswordField } from '../layout/password-field';
import { Problem } from '../layout/problem';
import { Session } from '../session';
import { ProviderButtons, providerProblem } from './providers';

@Component({
  selector: 'app-login-page',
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
        <h1 scCardTitle>Log in</h1>
        <p scCardDescription>For the admins of {{ environment.name }}</p>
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
          <button scButton type="button" variant="outline" (click)="withPasskey()">Log in with a passkey</button>
          <app-provider-buttons [returnTo]="returnTo()" />
          <a scLink class="self-center text-sm" routerLink="/forgot-password">Forgot password?</a>
        </div>
      </form>
    </div>
  `,
})
export class LoginPage {
  /** From the address: the page that asked for a login (session.ts). */
  readonly returnTo = input<string>();
  /** From the address too: a login provider refused. */
  readonly error = input<string>();
  protected readonly environment = environment;
  protected readonly problem = linkedSignal(() => providerProblem(this.error()));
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
    const answer = await authClient.signIn.email(this.model());
    this.problem.set(refusal(answer));
    if (this.problem()) return;
    // The account asks for a second step: no session yet.
    if (answer.data && 'twoFactorRedirect' in answer.data) {
      await this.router.navigate(['/two-factor'], { queryParamsHandling: 'preserve' });
    } else {
      await this.enter();
    }
  }

  /** The device asks which one, then for a fingerprint, a face or its PIN: worth two steps. */
  protected async withPasskey(): Promise<void> {
    this.problem.set(refusal(await authClient.signIn.passkey()));
    if (!this.problem()) await this.enter();
  }

  private async enter(): Promise<void> {
    await this.session.load();
    await this.router.navigateByUrl(this.returnTo() ?? '/');
  }
}
