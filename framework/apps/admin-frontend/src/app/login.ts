import { Component, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { createClient, type LoginResult } from '@unobase/client';

/** The backend's auth, on this app's origin: the session is a cookie, sent with the admin API's calls. */
export const auth = createClient().auth;

/** The login of a project's user with the admin role (docs/admin.md): email and password, then two-factor if on. */
@Component({
  selector: 'app-login',
  imports: [FormsModule],
  template: `
    <form class="login" (ngSubmit)="submit()">
      <h2>Log in</h2>
      <p class="muted">A user of the project with the admin role.</p>
      @if (ticket()) {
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
  protected email = '';
  protected password = '';
  protected code = '';
  protected readonly ticket = signal<string | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);

  protected async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const ticket = this.ticket();
      if (ticket) {
        await auth.verifyTwoFactor(ticket, { code: this.code.trim() });
      } else {
        const result: LoginResult = await auth.login(this.email.trim(), this.password);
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
