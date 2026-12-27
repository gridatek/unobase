import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { Form, type Written } from './form';

/** Where the email's link leads: with a token, or without one when the link is no longer good. */
@Component({
  selector: 'app-reset-password-page',
  imports: [Form, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>A new password</h1>
    @if (token()) {
      <app-form button="Save" [send]="save">
        <label>New password <input name="newPassword" type="password" autocomplete="new-password" minlength="8" required /></label>
      </app-form>
    } @else {
      <p role="alert">This link is too old, or was used already. <a routerLink="/forgot-password">Ask for another one.</a></p>
    }
  `,
})
export class ResetPasswordPage {
  /** From the address. */
  readonly token = input<string>();
  readonly #router = inject(Router);

  protected readonly save = async ({ newPassword }: Written) => {
    const { answered, authClient } = await import('./clients');
    await answered(authClient.resetPassword({ token: this.token()!, newPassword }));
    await this.#router.navigate(['/login']);
  };
}
