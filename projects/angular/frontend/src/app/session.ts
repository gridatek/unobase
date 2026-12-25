import { computed, inject, Injectable, signal } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';

import { authClient } from './clients';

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

  async load(): Promise<void> {
    this.current.set((await authClient.getSession()).data);
  }

  async logOut(): Promise<void> {
    await authClient.signOut();
    this.current.set(null);
  }
}

/** Not logged in: the login first, then the page asked. */
export const loggedIn: CanActivateFn = (_route, { url }) =>
  !!inject(Session).user() ||
  inject(Router).createUrlTree(['/login'], { queryParams: url === '/' ? {} : { returnTo: url } });

export const adminOnly: CanActivateFn = () => inject(Session).isAdmin() || inject(Router).createUrlTree(['/']);
