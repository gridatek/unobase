import { Component, inject, signal } from '@angular/core';

import { AdminApi, User, when } from './admin-api';
import { Api } from './api';
import { NewUser } from './new-user';
import { UserActions } from './user-actions';

/** The users, their roles, and what an admin does with them. */
@Component({
  selector: 'app-users',
  imports: [NewUser, UserActions],
  template: `
    <div class="toolbar">
      <input
        type="search"
        placeholder="Search by address or name"
        size="32"
        [value]="search()"
        (input)="find($any($event.target).value)"
      />
      @if (manages()) {
        <button class="action" (click)="adding.set(!adding())">New user</button>
      } @else if (!external) {
        <span class="muted">Log in to create, ban or delete a user, or act as one.</span>
      }
    </div>
    @if (adding()) {
      <app-new-user (created)="created($event)" />
    }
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
            @if (manages()) {
              <th></th>
            }
          </tr>
        </thead>
        <tbody>
          @for (user of users(); track user.id) {
            <tr class="user">
              <td>
                {{ user.email }}
                @if (user.external) {
                  <div class="muted">from the login server</div>
                }
                @if (user.banned) {
                  <div class="bad">banned</div>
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
              <td [class.good]="user.emailVerified" [class.warn]="!user.emailVerified">
                {{ user.emailVerified ? 'yes' : 'no' }}
              </td>
              <td [class.muted]="!user.twoFactorEnabled">{{ user.twoFactorEnabled ? 'on' : 'off' }}</td>
              <td>{{ when(user.createdAt) }}</td>
              <td>{{ when(user.lastSeenAt) }}</td>
              @if (manages()) {
                <td>
                  <button class="action" (click)="open.set(open() === user.id ? '' : user.id)">
                    {{ open() === user.id ? 'Close' : 'Manage' }}
                  </button>
                </td>
              }
            </tr>
            @if (manages() && open() === user.id) {
              <tr>
                <td colspan="8"><app-user-actions [user]="user" (told)="tell($event)" /></td>
              </tr>
            }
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
  /** The user whose actions are open: their id. */
  protected readonly open = signal('');
  protected readonly adding = signal(false);
  protected readonly manages = inject(Api).manages;
  protected readonly external = inject(Api).client.external;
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

  protected async created(email: string): Promise<void> {
    this.adding.set(false);
    await this.tell({ text: `${email} is created`, bad: false });
  }

  protected async tell(message: { text: string; bad: boolean }): Promise<void> {
    this.message.set(message);
    if (!message.bad) await this.load();
  }

  protected addRole(user: User): void {
    const role = prompt(`A role for ${user.email} (e.g. admin):`)?.trim();
    if (role) void this.setRole(user, role, null, true);
  }

  protected async setRole(user: User, role: string, app: string | null, granted: boolean): Promise<void> {
    try {
      await this.api.setRole(user, role, app, granted);
      await this.tell({
        text: granted ? `Gave ${role} to ${user.email}` : `Took ${role} away from ${user.email}`,
        bad: false,
      });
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
