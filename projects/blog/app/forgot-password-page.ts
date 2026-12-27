import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { Form, type Written } from './form';

@Component({
  selector: 'app-forgot-password-page',
  imports: [Form],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Forgot your password?</h1>
    @if (sent()) {
      <p role="status">If there is an account with this address, the link is on its way.</p>
    } @else {
      <app-form button="Send me a link" [send]="sendLink">
        <label>Email <input name="email" type="email" autocomplete="username" required /></label>
      </app-form>
    }
  `,
})
export class ForgotPasswordPage {
  protected readonly sent = signal(false);

  protected readonly sendLink = async ({ email }: Written) => {
    const { answered, authClient } = await import('./clients');
    await answered(authClient.requestPasswordReset({ email, redirectTo: '/reset-password' }));
    this.sent.set(true);
  };
}
