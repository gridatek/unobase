import { Component, inject, input, signal } from '@angular/core';
import { form, FormField, FormRoot, minLength, required } from '@angular/forms/signals';
import { Router, RouterLink } from '@angular/router';
import {
  ScButton,
  ScCard,
  ScCardBody,
  ScCardDescription,
  ScCardHeader,
  ScCardTitle,
  ScCheckbox,
  ScField,
  ScFieldErrors,
  ScFieldGroup,
  ScInput,
  ScLabel,
  ScLink,
} from '@semantic-components/ui';

import { authClient, refusal } from '../clients';
import { CodeField } from '../layout/code-field';
import { Problem } from '../layout/problem';
import { Session } from '../session';

/** The second step of a login (docs/auth/two-factor.md): the login page comes here when the account asks for it. */
@Component({
  selector: 'app-two-factor-page',
  imports: [
    CodeField,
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
    ScCheckbox,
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
        <h1 scCardTitle>Two-factor authentication</h1>
        <p scCardDescription>
          {{ recovery() ? 'One of the codes you kept: each works once.' : 'The code your authenticator app shows.' }}
        </p>
      </div>
      <form [formRoot]="second">
        <div scCardBody scFieldGroup>
          @if (recovery()) {
            <div scField>
              <label scLabel>Recovery code</label>
              <input scInput autocomplete="off" [formField]="second.code" />
              <div scFieldErrors></div>
            </div>
          } @else {
            <app-code-field [field]="second.code" />
          }
          <label scField orientation="horizontal">
            <input scCheckbox [formField]="second.trustDevice" />
            Don't ask again on this device for 30 days
          </label>
          <app-problem [text]="problem()" />
          <button scButton type="submit" [disabled]="second().submitting()">Log in</button>
          <button scButton type="button" variant="outline" (click)="change()">
            {{ recovery() ? 'Use the app' : 'Use a recovery code' }}
          </button>
          <a scLink class="self-center text-sm" routerLink="/login" queryParamsHandling="preserve">Back to the login</a>
        </div>
      </form>
    </div>
  `,
})
export class TwoFactorPage {
  /** From the login page: the page that asked for a login. */
  readonly returnTo = input<string>();
  protected readonly recovery = signal(false);
  protected readonly problem = signal('');
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly model = signal({ code: '', trustDevice: false });
  protected readonly second = form(
    this.model,
    (path) => {
      required(path.code, { message: 'The code is needed' });
      minLength(path.code, 6, { message: 'The whole code is needed' });
    },
    { submission: { action: () => this.send() } },
  );

  protected change(): void {
    this.recovery.update((recovery) => !recovery);
    this.problem.set('');
    this.second.code().reset('');
  }

  private async send(): Promise<void> {
    const { twoFactor } = authClient;
    this.problem.set(
      refusal(await (this.recovery() ? twoFactor.verifyBackupCode(this.model()) : twoFactor.verifyTotp(this.model()))),
    );
    if (this.problem()) return;
    await this.session.load();
    await this.router.navigateByUrl(this.returnTo() ?? '/');
  }
}
