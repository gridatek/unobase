import { Component, inject, OnInit, signal } from '@angular/core';
import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { createAuthClient } from 'better-auth/client';

import { answer, Api, RegisteredApp, User, UserAppRole } from './api';

/** An app of another company, and what it asks for or was allowed (its scopes). */
interface AskingApp {
  name: string;
  scopes: string[];
}

/** What the scopes on the consent page mean to the user. */
const SCOPES: Record<string, string> = {
  openid: 'Know who you are',
  profile: 'Your name',
  email: 'Your email address',
  offline_access: 'Keep you logged in',
};

/**
 * The company's login server (docs/auth/login-server.md): its login page (an app sent the user here), its consent page
 * (an app of another company asks for the user's data), the user's account, and the admins' page: the users' roles
 * in each app.
 */
@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit {
  private readonly client = inject(Api).client;
  /**
   * Better Auth's client, for the accounts. oauthProviderClient: on a page opened by an app, the app's request goes with
   * the login (or the consent), and the browser then goes back to the app.
   */
  private readonly auth = createAuthClient({ ...this.client.authOptions, plugins: [oauthProviderClient()] });
  private readonly query = new URLSearchParams(location.search);

  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly email = signal('');
  protected readonly password = signal('');

  /** The app that sent the user here (its client id), with a request the login server signed; or null. */
  protected readonly sentBy = this.query.has('sig') ? this.query.get('client_id') : null;
  /** On /consent: the app asking for the user's data. */
  protected readonly consentRequest = signal<AskingApp | null>(null);
  /** The apps of other companies the user allowed. */
  protected readonly consents = signal<{ id: string; clientId: string; name: string }[]>([]);

  /** Admins: the apps, the users, and a search in them. */
  protected readonly apps = signal<RegisteredApp[]>([]);
  protected readonly users = signal<UserAppRole[]>([]);
  protected readonly search = signal('');

  async ngOnInit(): Promise<void> {
    try {
      await this.loadUser();
    } catch (e) {
      this.showError(e);
    } finally {
      this.loading.set(false);
    }
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected scopeLabel(scope: string): string {
    return SCOPES[scope] ?? scope;
  }

  protected isAdmin(): boolean {
    return this.user()?.roles.includes('admin') ?? false;
  }

  protected hasRole(user: UserAppRole, app: string | null, role: string): boolean {
    return user.app_roles.some((r) => r.app === app && r.role === role);
  }

  protected async login(): Promise<void> {
    await this.run(async () => {
      await answer(this.auth.signIn.email({ email: this.email(), password: this.password() }));
      await this.afterLogin();
    });
  }

  protected async signup(): Promise<void> {
    await this.run(async () => {
      await answer(this.auth.signUp.email({ email: this.email(), password: this.password(), name: '' }));
      await this.afterLogin();
    });
  }

  protected async logout(): Promise<void> {
    await this.run(async () => {
      await answer(this.auth.signOut());
      this.user.set(null);
      this.consents.set([]);
      this.apps.set([]);
      this.users.set([]);
    });
  }

  protected async consent(accept: boolean): Promise<void> {
    // The browser goes back to the app: logged in, or told that the user refused.
    await this.run(() => answer(this.auth.oauth2.consent({ accept })));
  }

  protected async withdraw(id: string): Promise<void> {
    await this.run(async () => {
      await answer(this.auth.oauth2.deleteConsent({ id }));
      await this.loadConsents();
    });
  }

  protected async findUsers(): Promise<void> {
    await this.run(async () => {
      this.users.set(await this.client.rpc('admin_users', { search: this.search() }));
    });
  }

  protected async setRole(user: UserAppRole, app: string | null, role: string, granted: boolean): Promise<void> {
    await this.run(async () => {
      await this.client.rpc('admin_set_app_role', { user_id: user.id, app: app!, role_name: role, granted });
      await this.findUsers();
    });
  }

  /** Logged in: the account page, unless an app sent the user here (Better Auth's client goes back to it). */
  private async afterLogin(): Promise<void> {
    if (this.sentBy) return;
    this.password.set('');
    await this.loadUser();
  }

  private async loadUser(): Promise<void> {
    const user = (await answer(this.auth.getSession()))?.user as User | undefined;
    if (user && this.sentBy) {
      if (location.pathname !== '/consent') {
        // Already logged in when an app sends the user here: straight back to it.
        await answer(this.auth.oauth2.continue({ selected: true }));
        return;
      }
      const scopes = (this.query.get('scope') ?? '').split(' ').filter((scope) => scope !== '');
      this.consentRequest.set({ name: await this.appName(this.sentBy), scopes });
    }
    this.user.set(user ?? null);
    if (user && !this.sentBy) await this.loadAccount(user);
  }

  private async appName(clientId: string): Promise<string> {
    const app = await answer(this.auth.oauth2.publicClient({ query: { client_id: clientId } }));
    return app.client_name ?? clientId;
  }

  private async loadConsents(): Promise<void> {
    const consents = await answer(this.auth.oauth2.getConsents());
    this.consents.set(
      await Promise.all(
        consents.map(async ({ id, clientId }) => ({ id, clientId, name: await this.appName(clientId) })),
      ),
    );
  }

  private async loadAccount(user: User): Promise<void> {
    await this.loadConsents();
    if (user.roles.includes('admin')) {
      this.apps.set(await this.client.rpc('admin_apps'));
      await this.findUsers();
    }
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    this.error.set(null);
    try {
      await work();
    } catch (e) {
      this.showError(e);
    }
  }

  private showError(e: unknown): void {
    this.error.set(e instanceof Error ? e.message : String(e));
  }
}
