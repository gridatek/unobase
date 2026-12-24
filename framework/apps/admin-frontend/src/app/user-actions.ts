import { Component, inject, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { User, when } from './admin-api';
import { answer, Api } from './api';

/** What an admin does with a user (docs/features/admin.md, "The users"): Better Auth's endpoints, by its own client. */
@Component({
  selector: 'app-user-actions',
  imports: [FormsModule],
  template: `
    @if (user().banned) {
      <p class="toolbar">
        <span class="bad">
          Banned until {{ user().banExpires ? when(user().banExpires) : 'an admin lifts it'
          }}{{ user().banReason ? ': ' + user().banReason : '' }}
        </span>
        <button class="action" (click)="unban()">Lift the ban</button>
      </p>
    } @else {
      <form class="toolbar" (ngSubmit)="ban()">
        <input name="reason" placeholder="Why (the user doesn't see it)" size="32" [(ngModel)]="reason" />
        <select name="days" aria-label="For how long" [(ngModel)]="days">
          <option [ngValue]="0">Until an admin lifts it</option>
          <option [ngValue]="1">For a day</option>
          <option [ngValue]="7">For a week</option>
          <option [ngValue]="30">For 30 days</option>
        </select>
        <button class="action">Ban</button>
      </form>
    }
    <form class="toolbar" (ngSubmit)="setPassword()">
      <input
        name="password"
        type="password"
        placeholder="New password"
        size="32"
        autocomplete="new-password"
        [(ngModel)]="password"
      />
      <button class="action" [disabled]="!password">Set the password</button>
    </form>
    <div class="toolbar">
      <button class="action" (click)="actAs()">Act as this user</button>
      <button class="action bad" (click)="remove()">Delete the account</button>
    </div>
    @for (session of sessions(); track session.id) {
      <div class="toolbar">
        <button class="action" (click)="end(session.token)">End</button>
        <span>Session of {{ when(session.createdAt) }}</span>
        <span class="muted">{{ session.ipAddress }} {{ session.userAgent }}</span>
      </div>
    } @empty {
      <p class="muted">No session: they are logged in nowhere.</p>
    }
    @if (sessions().length > 1) {
      <button class="action" (click)="endAll()">End all their sessions</button>
    }
  `,
})
export class UserActions implements OnInit {
  readonly user = input.required<User>();
  /** Something was done, or refused: what to tell the admin. */
  readonly told = output<{ text: string; bad: boolean }>();
  protected readonly when = when;
  protected readonly sessions = signal<Session[]>([]);
  protected reason = '';
  protected days = 0;
  protected password = '';
  private readonly admin = inject(Api).auth.admin;

  ngOnInit(): void {
    void this.load();
  }

  protected ban(): Promise<void> {
    const until = this.days ? { banExpiresIn: this.days * 24 * 60 * 60 } : {};
    const banReason = this.reason.trim() || undefined;
    return this.run(this.admin.banUser({ userId: this.user().id, banReason, ...until }), 'is banned');
  }

  protected unban(): Promise<void> {
    return this.run(this.admin.unbanUser({ userId: this.user().id }), 'can log in again');
  }

  protected async setPassword(): Promise<void> {
    await this.run(this.admin.setUserPassword({ userId: this.user().id, newPassword: this.password }), 'has a new password');
    this.password = '';
  }

  protected end(sessionToken: string): Promise<void> {
    return this.run(this.admin.revokeUserSession({ sessionToken }), 'is logged out of it');
  }

  protected endAll(): Promise<void> {
    return this.run(this.admin.revokeUserSessions({ userId: this.user().id }), 'is logged out everywhere');
  }

  protected async remove(): Promise<void> {
    if (!confirm(`Delete ${this.user().email}, with their data and files? This can't be undone.`)) return;
    await this.run(this.admin.removeUser({ userId: this.user().id }), 'is deleted');
  }

  /** The browser's session becomes the user's: the page starts again as them. */
  protected async actAs(): Promise<void> {
    try {
      await answer(this.admin.impersonateUser({ userId: this.user().id }));
      location.reload();
    } catch (e) {
      this.told.emit({ text: (e as Error).message, bad: true });
    }
  }

  private async run(call: Parameters<typeof answer>[0], text: string): Promise<void> {
    try {
      await answer(call);
      this.told.emit({ text: `${this.user().email} ${text}`, bad: false });
      await this.load();
    } catch (e) {
      this.told.emit({ text: (e as Error).message, bad: true });
    }
  }

  private async load(): Promise<void> {
    const { sessions } = await answer(this.admin.listUserSessions({ userId: this.user().id }));
    this.sessions.set(sessions);
  }
}

interface Session {
  id: string;
  token: string;
  createdAt: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}
