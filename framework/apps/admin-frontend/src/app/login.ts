import { Component, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { LoginResult } from '@unobase/client';

import { Api, EXTERNAL_AUTH } from './api';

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
      @if (externalAuth) {
        <!-- The login server's page, then back here. -->
      } @else if (ticket()) {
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
  protected readonly externalAuth = inject(EXTERNAL_AUTH);
  protected email = '';
  protected password = '';
  protected code = '';
  protected readonly ticket = signal<string | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  private readonly auth = inject(Api).client.auth;

  protected async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      if (this.externalAuth) {
        // The page leaves for the login server, and comes back logged in.
        await this.auth.login();
        return;
      }
      const ticket = this.ticket();
      if (ticket) {
        await this.auth.verifyTwoFactor(ticket, { code: this.code.trim() });
      } else {
        const result: LoginResult = await this.auth.login(this.email.trim(), this.password);
        if ('ticket' in result) {
          this.ticket.set(result.ticket);
          return;
        }
      }
      this.loggedIn.emit();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
