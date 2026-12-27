import { Component, inject, OnInit, signal } from '@angular/core';
import { UnobaseError } from '@unobase/client';

import { Api, User, Wish } from './api';

/**
 * Partner Rewards, an app of another company: "Log in with your company account". Registered on the company's login
 * server (projects/accounts) as not trusted, so each user allows it first, on the consent page there, and can take that
 * back on their account page (docs/auth/login-server.md, "Apps of other companies"). It gets the user's address, and
 * gives its own roles.
 */
@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit {
  private readonly client = inject(Api).client;

  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);

  protected readonly wishes = signal<Wish[]>([]);
  protected readonly wish = signal('');

  async ngOnInit(): Promise<void> {
    // A call refused with 401: the session ended, or its access was taken back and the token can't be refreshed.
    this.client.onLoggedOut(() => {
      this.user.set(null);
      this.error.set('You were logged out.');
    });
    try {
      // Back from the login server without logging in: refused on the consent page (access_denied), for example.
      const refused = await this.client.external.loginError();
      if (refused) {
        this.error.set(
          refused.code === 'access_denied'
            ? 'You did not allow Partner Rewards to use your company account.'
            : refused.message,
        );
      }
      const user = await this.client.external.user();
      this.user.set(user);
      if (user) this.wishes.set(await this.client.rpc('my_wishes'));
    } catch (e) {
      await this.showError(e);
    } finally {
      this.loading.set(false);
    }
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected roles(): string {
    const roles = this.user()?.roles ?? [];
    return roles.length === 0 ? 'none' : roles.join(', ');
  }

  protected async login(): Promise<void> {
    await this.run(() => this.client.external.login());
  }

  protected async logout(): Promise<void> {
    await this.run(() => this.client.external.logout());
  }

  protected async addWish(): Promise<void> {
    await this.run(async () => {
      const wish = this.wish();
      await this.client.rpc('add_wish', { wish });
      if (this.wish() === wish) this.wish.set('');
      this.wishes.set(await this.client.rpc('my_wishes'));
    });
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    this.error.set(null);
    try {
      await work();
    } catch (e) {
      await this.showError(e);
    }
  }

  private async showError(e: unknown): Promise<void> {
    // A refused token: onLoggedOut (above) shows it.
    if (e instanceof UnobaseError && e.status === 401 && this.user() === null) return;
    this.error.set(e instanceof Error ? e.message : String(e));
  }
}
