import { computed, inject, Injectable, signal } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';

import { authClient, onRefused, refusal } from './clients';

/** Who is logged in. Read before the app's first page (app.config.ts), then after each login and logout. */
@Injectable({ providedIn: 'root' })
export class Session {
  private readonly current = signal<(typeof authClient.$Infer)['Session'] | null>(null);
  readonly user = computed(() => this.current()?.user ?? null);
  /** Which of the user's sessions is this device's. */
  readonly token = computed(() => this.current()?.session.token);
  /** To show the pages only: the backend checks each call. */
  readonly isAdmin = computed(() => (this.user()?.role ?? '').split(',').includes('admin'));
  /** An admin acts as this user (docs/features/admin.md). */
  readonly impersonated = computed(() => !!this.current()?.session.impersonatedBy);
  private readonly router = inject(Router);
  private checking = false;
  private loggingOut = false;

  constructor() {
    onRefused(() => void this.check());
  }

  async load(): Promise<void> {
    const { data, error } = await authClient.getSession();
    // Not reached: nobody is logged out for that.
    if (!error) this.current.set(data);
  }

  /** A call was refused: a wrong code, or the session ended elsewhere (logged out, banned, too old). Then the login, and back. */
  private async check(): Promise<void> {
    // While logging out, what still loads is refused: the login comes anyway.
    if (!this.user() || this.checking || this.loggingOut) return;
    this.checking = true;
    await this.load();
    this.checking = false;
    if (!this.user()) await this.router.navigate(['/login'], { queryParams: { returnTo: this.router.url } });
  }

  /** Why it wasn't done, or empty: without a connection, the session is still open. */
  async logOut(): Promise<string> {
    this.loggingOut = true;
    const problem = refusal(await authClient.signOut());
    if (!problem) this.current.set(null);
    this.loggingOut = false;
    return problem;
  }
}

/** Not logged in: the login first, then the page asked. */
export const loggedIn: CanActivateFn = (_route, { url }) =>
  !!inject(Session).user() ||
  inject(Router).createUrlTree(['/login'], { queryParams: url === '/' ? {} : { returnTo: url } });

export const adminOnly: CanActivateFn = () => inject(Session).isAdmin() || inject(Router).createUrlTree(['/']);
