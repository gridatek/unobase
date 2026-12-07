import { Component, inject, OnInit, signal } from '@angular/core';
import { UnobaseError } from '@unobase/client';

import { Api, Consent, ConsentRequest, RegisteredApp, User, UserAppRole } from './api';

/** A user's roles in the apps (admin_users' app_roles, a jsonb). */
type AppRole = { app: string; role: string };

/** What the scopes on the consent page mean to the user. */
const SCOPES: Record<string, string> = {
  openid: 'Know who you are',
  profile: 'Your name',
  email: 'Your email address',
  offline_access: 'Keep you logged in',
};

/**
 * The company's login server (docs/login-server.md): its login page (an app sent the user here), its consent page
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

  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly email = signal('');
  protected readonly password = signal('');

  /** The app that sent the user to log in (its client id), or null. */
  protected readonly loginRequest = this.client.auth.loginRequest();
  /** On /consent: the app asking for the user's data. */
  protected readonly consentRequest = signal<ConsentRequest | null>(null);
  /** The apps of other companies the user allowed. */
  protected readonly consents = signal<Consent[]>([]);

  /** Admins: the apps, the users, and a search in them. */
  protected readonly apps = signal<RegisteredApp[]>([]);
  protected readonly users = signal<UserAppRole[]>([]);
  protected readonly search = signal('');

  async ngOnInit(): Promise<void> {
    try {
      const user = await this.client.auth.me();
      // Already logged in when an app sends the user here: straight back to it.
      if (user && this.client.auth.continueLogin()) return;
      this.user.set(user);
      if (user) await this.loadAccount(user);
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
    return (user.app_roles as AppRole[]).some((r) => r.app === app && r.role === role);
  }

  protected async login(): Promise<void> {
    await this.run(async () => {
      const result = await this.client.auth.login(this.email(), this.password());
      if ('twoFactorRequired' in result) {
        throw new Error('Two-factor authentication is not set up on this page yet.');
      }
      await this.afterLogin(result.user);
    });
  }

  protected async signup(): Promise<void> {
    await this.run(async () => {
      const result = await this.client.auth.signup(this.email(), this.password());
      await this.afterLogin(result.user);
    });
  }

  protected async logout(): Promise<void> {
    await this.run(async () => {
      await this.client.auth.logout();
      this.user.set(null);
      this.consents.set([]);
      this.apps.set([]);
      this.users.set([]);
    });
  }

  protected async consent(accept: boolean): Promise<void> {
    await this.run(() => this.client.auth.consent(accept));
  }

  protected async withdraw(clientId: string): Promise<void> {
    await this.run(async () => {
      await this.client.auth.withdrawConsent(clientId);
      this.consents.set(await this.client.auth.consents());
    });
  }

  protected async findUsers(): Promise<void> {
    await this.run(async () => {
      this.users.set(await this.client.rpc('admin_users', { search: this.search() }));
    });
  }

  protected async setRole(user: UserAppRole, app: string | null, role: string, granted: boolean): Promise<void> {
    await this.run(async () => {
      await this.client.rpc('admin_set_app_role', { user_id: user.id!, app: app!, role_name: role, granted });
      await this.findUsers();
    });
  }

  /** Logged in: back to the app that sent the user here, or the account page. */
  private async afterLogin(user: User): Promise<void> {
    if (this.client.auth.continueLogin()) return;
    this.password.set('');
    this.user.set(user);
    await this.loadAccount(user);
  }

  private async loadAccount(user: User): Promise<void> {
    this.consentRequest.set(await this.client.auth.consentRequest());
    if (this.consentRequest()) return;
    this.consents.set(await this.client.auth.consents());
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
    this.error.set(e instanceof UnobaseError || e instanceof Error ? e.message : String(e));
  }
}
