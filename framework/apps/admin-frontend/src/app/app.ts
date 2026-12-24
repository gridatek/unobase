import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { UnobaseError } from '@unobase/client';

import { AdminApi } from './admin-api';
import { Api } from './api';
import { Login } from './login';

/** What the backend says of this visitor: the admin, one acting as a user, a login to do, no admin role… */
type Access = 'checking' | 'admin' | 'acting' | 'login' | 'forbidden' | 'unreachable';

/**
 * The framework's admin app (docs/features/admin.md): the state of one project's database, through the admin backend (or the
 * project's backend with the admin feature), for a user with the admin role.
 */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Login],
  template: `
    <header>
      <h1>Admin</h1>
      <span class="muted">{{ project() }}</span>
      @if (loggedIn()) {
        <button class="link" (click)="logout()">Log out</button>
      } @else if (access() === 'admin' && !external) {
        <button class="link" (click)="access.set('login')">Log in</button>
      }
    </header>
    @switch (access()) {
      @case ('admin') {
        <nav>
          @for (link of links; track link.path) {
            <a [routerLink]="link.path" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }">{{
              link.label
            }}</a>
          }
        </nav>
        <main><router-outlet /></main>
      }
      @case ('acting') {
        <main>
          <p>You are {{ actingAs() }} here, for an hour at most: open the app in this browser to see it as they do.</p>
          <button class="action" (click)="stopActing()">Back to my account</button>
        </main>
      }
      @case ('login') {
        <main><app-login (loggedIn)="check()" /></main>
      }
      @case ('forbidden') {
        <main><p class="bad">This account doesn't have the admin role in this project.</p></main>
      }
      @case ('unreachable') {
        <main><p class="bad">The backend is not reachable.</p></main>
      }
    }
  `,
})
export class App {
  protected readonly links = [
    { path: '/', label: 'Overview' },
    { path: '/users', label: 'Users' },
    { path: '/jobs', label: 'Jobs' },
    { path: '/emails', label: 'Emails' },
    { path: '/files', label: 'Files' },
  ];
  protected readonly project = signal('');
  protected readonly access = signal<Access>('checking');
  /** Logged in on this app (not just dev mode from this machine): the logout button. */
  protected readonly loggedIn = signal(false);
  /** The user the admin acts as: their address. */
  protected readonly actingAs = signal('');
  protected readonly external = inject(Api).client.external;
  private readonly api = inject(AdminApi);
  private readonly manages = inject(Api).manages;
  private readonly auth = inject(Api).auth;

  constructor() {
    void this.check();
  }

  protected async check(): Promise<void> {
    // First: back from the login server (external mode), the client takes its token; else, the session cookie's user.
    const own = this.external ? null : (await this.auth.getSession()).data;
    const user = this.external ? await this.external.user().catch(() => null) : own?.user;
    this.loggedIn.set(!!user);
    this.manages.set(!!own);
    if (own?.session.impersonatedBy) {
      this.actingAs.set(own.user.email);
      this.access.set('acting');
      return;
    }
    try {
      this.project.set((await this.api.overview()).project);
      this.access.set('admin');
    } catch (e) {
      const status = e instanceof UnobaseError ? e.status : 0;
      this.access.set(status === 401 ? 'login' : status === 403 ? 'forbidden' : 'unreachable');
    }
  }

  protected async stopActing(): Promise<void> {
    await this.auth.admin.stopImpersonating();
    await this.check();
  }

  protected async logout(): Promise<void> {
    if (this.external) await this.external.logout();
    else await this.auth.signOut();
    this.project.set('');
    await this.check();
  }
}
