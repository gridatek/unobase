import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Form, type Written } from './form';

@Component({
  selector: 'app-login-page',
  imports: [Form, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Log in</h1>
    <app-form button="Log in" [send]="logIn">
      <label>Email <input name="email" type="email" autocomplete="username" required /></label>
      <label>Password <input name="password" type="password" autocomplete="current-password" required /></label>
    </app-form>
    <p><a routerLink="/signup">Make an account</a> or <a routerLink="/forgot-password">Forgot your password?</a></p>
  `,
})
export class LoginPage {
  protected readonly logIn = async ({ email, password }: Written) => {
    const { answered, authClient } = await import('./clients');
    await answered(authClient.signIn.email({ email, password }));
    location.assign('/'); // a new page, which the server renders for who has logged in
  };
}
