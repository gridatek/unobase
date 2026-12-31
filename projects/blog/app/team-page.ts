import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs';

import { Form, type Written } from './form';
import { Session } from './session';

/** A visitor logs in first. */
export const loggedIn: CanActivateFn = () => {
  const login = inject(Router).parseUrl('/login');
  return inject(HttpClient).get<object | null>('/api/auth/get-session').pipe(map((session) => !!session || login));
};

/** For admins, who make the accounts of those who write or run the blog; the API checks it too. */
@Component({
  selector: 'app-team-page',
  imports: [Form],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>The team</h1>
    @if (!session.isAdmin()) {
      <p role="alert">Only admins add people here.</p>
    } @else if (added()) {
      <p role="status">{{ added() }} gets an email, with a link to choose a password.</p>
      <button type="button" (click)="added.set('')">Add someone else</button>
    } @else {
      <app-form button="Add" [send]="add">
        <label>Name <input name="name" required /></label>
        <label>Email <input name="email" type="email" required /></label>
        <label>
          Role
          <select name="role">
            <option value="author">Author</option>
            <option value="admin">Admin</option>
          </select>
        </label>
      </app-form>
    }
  `,
})
export class TeamPage {
  protected readonly session = inject(Session);
  protected readonly added = signal('');

  protected readonly add = async ({ name, email, role }: Written) => {
    const { addToTeam } = await import('./clients');
    await addToTeam({ name, email, role: role as 'author' | 'admin' });
    this.added.set(name);
  };
}
