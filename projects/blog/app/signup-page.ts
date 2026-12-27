import { ChangeDetectionStrategy, Component } from '@angular/core';

import { Form, type Written } from './form';

@Component({
  selector: 'app-signup-page',
  imports: [Form],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Make an account</h1>
    <app-form button="Make an account" [send]="signUp">
      <label>Name <input name="name" autocomplete="name" required /></label>
      <label>Email <input name="email" type="email" autocomplete="username" required /></label>
      <label>Password <input name="password" type="password" autocomplete="new-password" minlength="8" required /></label>
    </app-form>
  `,
})
export class SignupPage {
  protected readonly signUp = async ({ name, email, password }: Written) => {
    const { answered, authClient } = await import('./clients');
    await answered(authClient.signUp.email({ name, email, password }));
    location.assign('/'); // logged in: a new page, which the server renders for them
  };
}
