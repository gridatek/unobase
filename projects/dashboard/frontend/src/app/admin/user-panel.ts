import { DatePipe } from '@angular/common';
import { Component, inject, model, output, resource, signal } from '@angular/core';
import { form, FormField, FormRoot, minLength, required } from '@angular/forms/signals';
import { Router } from '@angular/router';
import {
  ScButton,
  ScField,
  ScInput,
  ScLabel,
  ScNativeSelect,
  ScNativeSelectContainer,
  ScNativeSelectIcon,
  ScNativeSelectOption,
  ScSheet,
  ScSheetClose,
  ScSheetDescription,
  ScSheetHeader,
  ScSheetPortal,
  ScSheetProvider,
  ScSheetTitle,
  ScToaster,
} from '@semantic-components/ui';
import { SiChevronDownIcon, SiXIcon } from '@semantic-icons/lucide-icons';
import type { UserWithRole } from 'better-auth/plugins';

import { answered, authClient } from '../clients';
import { ConfirmDialog } from '../layout/confirm-dialog';
import { PasswordField } from '../layout/password-field';
import { Problem } from '../layout/problem';
import { Session } from '../session';
import { AdminSwitch } from './admin-switch';

const DAY = 24 * 60 * 60;

/**
 * What an admin does with one user (docs/features/admin.md, "The users"): Better Auth's admin endpoints; one role at a
 * time, Unobase's.
 */
@Component({
  selector: 'app-user-panel',
  imports: [
    AdminSwitch,
    ConfirmDialog,
    DatePipe,
    FormField,
    FormRoot,
    PasswordField,
    Problem,
    ScButton,
    ScField,
    ScInput,
    ScLabel,
    ScNativeSelect,
    ScNativeSelectContainer,
    ScNativeSelectIcon,
    ScNativeSelectOption,
    ScSheet,
    ScSheetClose,
    ScSheetDescription,
    ScSheetHeader,
    ScSheetPortal,
    ScSheetProvider,
    ScSheetTitle,
    SiChevronDownIcon,
    SiXIcon,
  ],
  template: `
    <div scSheetProvider [open]="!!user()" (openChange)="$event || user.set(undefined)">
      <ng-template scSheetPortal>
        <div scSheet class="overflow-y-auto">
          <button scSheetClose>
            <svg siXIcon></svg>
            <span class="sr-only">Close</span>
          </button>
          @if (user(); as user) {
            <div scSheetHeader>
              <h2 scSheetTitle>{{ user.name }}</h2>
              <p scSheetDescription>{{ user.email }}</p>
            </div>
            <div class="flex flex-col gap-6 px-4 pb-4">
              <app-admin-switch [user]="user" [roles]="user.role?.split(',') ?? []" (changed)="hasRoles(user, $event)" />

              <section class="flex flex-col gap-3">
                <h3 class="font-medium">Ban</h3>
                @if (user.banned) {
                  <p class="text-sm">
                    Banned until {{ (user.banExpires | date: 'medium') ?? 'an admin lifts it'
                    }}{{ user.banReason ? ': ' + user.banReason : '' }}
                  </p>
                  <button scButton variant="outline" (click)="unban()">Lift the ban</button>
                } @else {
                  <form class="flex flex-col gap-3" [formRoot]="ban">
                    <div scField>
                      <label scLabel>Reason</label>
                      <input scInput [formField]="ban.reason" />
                    </div>
                    <div scField>
                      <label scLabel>For how long</label>
                      <div scNativeSelectContainer class="w-full">
                        <select scNativeSelect [formField]="ban.days">
                          <option scNativeSelectOption value="">Until an admin lifts it</option>
                          <option scNativeSelectOption value="1">A day</option>
                          <option scNativeSelectOption value="7">A week</option>
                          <option scNativeSelectOption value="30">30 days</option>
                        </select>
                        <svg siChevronDownIcon scNativeSelectIcon></svg>
                      </div>
                    </div>
                    <button scButton type="submit" variant="outline">Ban</button>
                  </form>
                }
              </section>

              <section class="flex flex-col gap-3">
                <h3 class="font-medium">Where they are logged in</h3>
                <app-problem [text]="sessions.error()?.message" />
                @if (sessions.hasValue()) {
                  @for (session of sessions.value(); track session.id) {
                    <div class="flex items-center justify-between gap-2 text-sm">
                      <div class="min-w-0">
                        <p>Since {{ session.createdAt | date: 'medium' }}</p>
                        <p class="truncate text-muted-foreground">{{ session.userAgent }}</p>
                      </div>
                      <button scButton size="sm" variant="outline" (click)="end(session.token)">
                        End this session
                      </button>
                    </div>
                  } @empty {
                    <p class="text-sm text-muted-foreground">Logged in nowhere</p>
                  }
                }
              </section>

              <form class="flex flex-col gap-3" [formRoot]="choosing">
                <app-password-field label="New password" [field]="choosing.password" />
                <button scButton type="submit" variant="outline">Set the password</button>
              </form>

              <div class="flex flex-col gap-2">
                <button scButton variant="outline" (click)="actAs()">Act as this user</button>
                <button scButton variant="destructive" (click)="deleting.set(true)">Delete the account</button>
                <app-confirm-dialog
                  heading="Delete this account?"
                  confirm="Delete"
                  variant="destructive"
                  description="{{ user.email }}, with what is theirs in the project. This can't be undone."
                  [(open)]="deleting"
                  (confirmed)="remove()"
                />
              </div>
            </div>
          }
        </div>
      </ng-template>
    </div>
  `,
})
export class UserPanel {
  /** None: closed. */
  readonly user = model.required<UserWithRole | undefined>();
  readonly changed = output<void>();
  protected readonly deleting = signal(false);
  protected readonly sessions = resource({
    params: () => this.user()?.id,
    loader: async ({ params: userId }) => answered(await authClient.admin.listUserSessions({ userId })).sessions,
  });

  protected readonly ban = form(signal({ reason: '', days: '' }), {
    submission: {
      action: async (field) => {
        const { reason, days } = field().value();
        const ban = { banReason: reason || undefined, banExpiresIn: days ? Number(days) * DAY : undefined };
        const done = await this.run(
          'is banned',
          async (userId) => answered(await authClient.admin.banUser({ userId, ...ban })).user,
        );
        if (done) field().reset({ reason: '', days: '' });
      },
    },
  });
  protected readonly choosing = form(
    signal({ password: '' }),
    (path) => {
      required(path.password, { message: 'A password is needed' });
      minLength(path.password, 8, { message: '8 characters at least' });
    },
    {
      submission: {
        action: async (field) => {
          const newPassword = field().value().password;
          const done = await this.run('has a new password', async (userId) => {
            answered(await authClient.admin.setUserPassword({ userId, newPassword }));
          });
          if (done) field().reset({ password: '' });
        },
      },
    },
  );
  private readonly toaster = inject(ScToaster);
  private readonly session = inject(Session);
  private readonly router = inject(Router);

  /** The panel may show someone else by now. */
  protected hasRoles(user: UserWithRole, roles: string[]): void {
    this.user.update((shown) => (shown?.id === user.id ? { ...shown, role: roles.join(',') } : shown));
    this.changed.emit();
  }

  protected async unban(): Promise<void> {
    await this.run('can log in again', async (userId) => answered(await authClient.admin.unbanUser({ userId })).user);
  }

  protected async end(sessionToken: string): Promise<void> {
    await this.run('is logged out there', async () => {
      answered(await authClient.admin.revokeUserSession({ sessionToken }));
    });
  }

  protected async remove(): Promise<void> {
    const done = await this.run('is deleted', async (userId) => {
      answered(await authClient.admin.removeUser({ userId }));
    });
    if (done) this.user.set(undefined);
  }

  /** This browser's session becomes theirs; the frame has the way back. */
  protected async actAs(): Promise<void> {
    try {
      answered(await authClient.admin.impersonateUser({ userId: this.user()!.id }));
    } catch (e) {
      this.toaster.show({ variant: 'error', title: (e as Error).message });
      return;
    }
    await this.session.load();
    await this.router.navigateByUrl('/');
  }

  /** Does it, and says so; the call answers the user when it changes what the panel shows. False: refused. */
  private async run(
    done: string,
    call: (userId: string) => Promise<UserWithRole | void>,
  ): Promise<boolean> {
    const user = this.user()!;
    try {
      const changed = await call(user.id);
      // The panel may show someone else by now.
      if (changed) this.user.update((shown) => (shown?.id === user.id ? changed : shown));
    } catch (e) {
      this.toaster.show({ variant: 'error', title: (e as Error).message });
      return false;
    }
    this.toaster.show({ variant: 'success', title: `${user.email} ${done}` });
    this.sessions.reload();
    this.changed.emit();
    return true;
  }
}
