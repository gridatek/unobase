import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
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
      @if (session.user(); as user) {
        <span>Hello {{ user.name }}</span>
        <button type="button" (click)="logOut()">Log out</button>
      } @else {
        <a routerLink="/login">Log in</a>
      }
    </header>
    <main><router-outlet /></main>
  `,
})
export class App {
  protected readonly session = inject(Session);

  protected async logOut() {
    const { authClient } = await import('./clients');
    await authClient.signOut();
    location.assign('/'); // a new page, which the server renders for a visitor
  }
}
