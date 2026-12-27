import { afterNextRender, ChangeDetectionStrategy, Component, signal } from '@angular/core';

@Component({
  selector: 'app-login-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Log in</h1>
    <form (submit)="logIn($event)">
      <label>Email <input name="email" type="email" autocomplete="username" required /></label>
      <label>Password <input name="password" type="password" autocomplete="current-password" required /></label>
      <button [disabled]="busy()">Log in</button>
      @if (problem()) {
        <p role="alert">{{ problem() }}</p>
      }
    </form>
  `,
})
export class LoginPage {
  /** Until the browser has taken over the page, then while a login is checked. */
  protected readonly busy = signal(true);
  protected readonly problem = signal('');

  constructor() {
    afterNextRender(() => this.busy.set(false));
  }

  protected async logIn(event: Event) {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    this.busy.set(true);
    try {
      const { authClient } = await import('./clients');
      const { error } = await authClient.signIn.email({ email: String(form.get('email')), password: String(form.get('password')) });
      if (error) throw new Error(error.message);
      location.assign('/'); // a new page, which the server renders for who has logged in
    } catch (error) {
      this.problem.set((error as Error).message);
      this.busy.set(false);
    }
  }
}
