import { Component, inject, signal } from '@angular/core';

import { AdminApi, User, when } from './admin-api';

/** The users, their roles, and giving or taking away a role. */
@Component({
  selector: 'app-users',
  template: `
    <div class="toolbar">
      <input
        type="search"
        placeholder="Search by address or name"
        size="32"
        [value]="search()"
        (input)="find($any($event.target).value)"
      />
    </div>
    @if (message(); as m) {
      <p [class.bad]="m.bad">{{ m.text }}</p>
    }
    @if (users().length === 0) {
      <p class="muted">No users.</p>
    } @else {
      <table>
        <thead>
          <tr>
            <th>Address</th>
            <th>Name</th>
            <th>Roles</th>
            <th>Verified</th>
            <th>2FA</th>
            <th>Created</th>
            <th>Last seen</th>
          </tr>
        </thead>
        <tbody>
          @for (user of users(); track user.id) {
            <tr>
              <td>
                {{ user.email }}
                @if (user.external) {
                  <div class="muted">from the login server</div>
                }
              </td>
              <td>{{ user.name || '—' }}</td>
              <td>
                @for (r of user.roles; track r.role + r.app) {
                  <span class="tag">
                    {{ r.app ? r.role + ' · ' + r.app : r.role }}
                    @if (!user.external) {
                      <button title="Take this role away" (click)="setRole(user, r.role, r.app, false)">×</button>
                    }
                  </span>
                }
                @if (user.external) {
                  @if (user.roles.length === 0) {
                    <span class="muted">in its tokens</span>
                  }
                } @else {
                  <button class="action" (click)="addRole(user)">+ role</button>
                }
              </td>
              <td [class.good]="user.email_verified" [class.warn]="!user.email_verified">
                {{ user.email_verified ? 'yes' : 'no' }}
              </td>
              <td [class.muted]="!user.two_factor_enabled">{{ user.two_factor_enabled ? 'on' : 'off' }}</td>
              <td>{{ when(user.created_at) }}</td>
              <td>{{ when(user.last_seen_at) }}</td>
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class UsersPage {
  private readonly api = inject(AdminApi);
  protected readonly users = signal<User[]>([]);
  protected readonly search = signal('');
  protected readonly message = signal<{ text: string; bad: boolean } | null>(null);
  protected readonly when = when;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    void this.load();
  }

  protected find(search: string): void {
    this.search.set(search);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.load(), 250);
  }

  protected addRole(user: User): void {
    const role = prompt(`A role for ${user.email} (e.g. admin):`)?.trim();
    if (role) void this.setRole(user, role, null, true);
  }

  protected async setRole(user: User, role: string, app: string | null, granted: boolean): Promise<void> {
    try {
      await this.api.setRole(user, role, app, granted);
      this.message.set({
        text: granted ? `Gave ${role} to ${user.email}` : `Took ${role} away from ${user.email}`,
        bad: false,
      });
      await this.load();
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  private async load(): Promise<void> {
    try {
      this.users.set(await this.api.users(this.search()));
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }
}
