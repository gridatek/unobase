import { Component, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { Api } from './api';

/**
 * The login of a project's user with the admin role (docs/features/admin.md): email and password, then two-factor if on; in
 * external mode (docs/auth/external-auth.md), at the login server.
 */
@Component({
  selector: 'app-login',
  imports: [FormsModule],
  template: `
    <form class="login" (ngSubmit)="submit()">
      <h2>Log in</h2>
      <p class="muted">A user of the project with the admin role.</p>
      @if (external) {
        <!-- The login server's page, then back here. -->
      } @else if (codeAsked()) {
        <label
          >Code from the authenticator app <input name="code" [(ngModel)]="code" autocomplete="one-time-code"
        /></label>
      } @else {
        <label>Email <input name="email" type="email" [(ngModel)]="email" autocomplete="username" /></label>
        <label>
          Password <input name="password" type="password" [(ngModel)]="password" autocomplete="current-password" />
        </label>
      }
      @if (error()) {
        <p class="bad">{{ error() }}</p>
      }
      <button type="submit" [disabled]="busy()">Log in</button>
    </form>
  `,
})
export class Login {
  readonly loggedIn = output<void>();
  protected readonly external = inject(Api).client.external;
  protected email = '';
  protected password = '';
  protected code = '';
  /** The password was right, and two-factor is on: the code is asked. */
  protected readonly codeAsked = signal(false);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  private readonly auth = inject(Api).auth;

  protected async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      // The page leaves for the login server, and comes back logged in.
      if (this.external) return await this.external.login();
      const { data, error } = this.codeAsked()
        ? await this.auth.twoFactor.verifyTotp({ code: this.code.trim() })
        : await this.auth.signIn.email({ email: this.email.trim(), password: this.password });
      if (error) throw new Error(error.message ?? error.statusText);
      if ('twoFactorRedirect' in data) {
        this.codeAsked.set(true);
        return;
      }
      this.loggedIn.emit();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
