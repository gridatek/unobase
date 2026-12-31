import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';

import { Session } from './session';

@Component({
  selector: 'app-root',
  imports: [RouterLink, RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <a routerLink="/">The blog</a>
      @if (session.isAuthor()) {
        <a routerLink="/write">Write</a>
      }
      @if (session.isAdmin()) {
        <a routerLink="/team">Team</a>
      }
      @if (session.user(); as user) {
        <span>Hello {{ user.name }}</span>
        <button type="button" (click)="logOut()">Log out</button>
        @if (logoutFailed()) {
          <span role="alert">Could not log out. Try again.</span>
        }
      } @else {
        <a routerLink="/login">Log in</a>
      }
    </header>
    <main><router-outlet /></main>
  `,
})
export class App {
  protected readonly session = inject(Session);
  protected readonly logoutFailed = signal(false);

  protected async logOut() {
    this.logoutFailed.set(false);
    try {
      const { authClient, answered } = await import('./clients');
      await answered(authClient.signOut());
      location.assign('/'); // a new page, which the server renders for a visitor
    } catch {
      this.logoutFailed.set(true);
    }
  }
}
