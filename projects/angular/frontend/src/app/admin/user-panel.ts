import { DatePipe } from '@angular/common';
import { Component, computed, inject, input, output, resource, signal } from '@angular/core';
import { form, FormField, FormRoot, minLength, required } from '@angular/forms/signals';
import { Router } from '@angular/router';
import {
  ScAlertDialog,
  ScAlertDialogAction,
  ScAlertDialogCancel,
  ScAlertDialogDescription,
  ScAlertDialogFooter,
  ScAlertDialogHeader,
  ScAlertDialogPortal,
  ScAlertDialogProvider,
  ScAlertDialogTitle,
  ScAlertDialogTrigger,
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
  ScSwitch,
  ScToaster,
} from '@semantic-components/ui';
import { SiChevronDownIcon, SiXIcon } from '@semantic-icons/lucide-icons';
import type { UserWithRole } from 'better-auth/plugins';

import { authClient, refusal } from '../clients';
import { PasswordField } from '../layout/password-field';
import { Session } from '../session';

const DAY = 24 * 60 * 60;

/** What an admin does with one user: Better Auth's admin endpoints (docs/features/admin.md, "The users"). */
@Component({
  selector: 'app-user-panel',
  imports: [
    DatePipe,
    FormField,
    FormRoot,
    PasswordField,
    ScAlertDialog,
    ScAlertDialogAction,
    ScAlertDialogCancel,
    ScAlertDialogDescription,
    ScAlertDialogFooter,
    ScAlertDialogHeader,
    ScAlertDialogPortal,
    ScAlertDialogProvider,
    ScAlertDialogTitle,
    ScAlertDialogTrigger,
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
    ScSwitch,
    SiChevronDownIcon,
    SiXIcon,
  ],
  template: `
    <div scSheetProvider [open]="!!user()" (openChange)="$event || closed.emit()">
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
              <div scField orientation="horizontal">
                <input scSwitch [checked]="isAdmin()" (checkedChange)="setAdmin($event)" />
                <label scLabel>Admin</label>
              </div>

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
                @for (session of sessions.value(); track session.id) {
                  <div class="flex items-center justify-between gap-2 text-sm">
                    <div class="min-w-0">
                      <p>Since {{ session.createdAt | date: 'medium' }}</p>
                      <p class="truncate text-muted-foreground">{{ session.userAgent }}</p>
                    </div>
                    <button scButton size="sm" variant="outline" (click)="end(session.token)">End this session</button>
                  </div>
                } @empty {
                  @if (sessions.hasValue()) {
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
                <div scAlertDialogProvider>
                  <button scButton scAlertDialogTrigger variant="destructive" class="w-full">Delete the account</button>
                  <ng-template scAlertDialogPortal>
                    <div scAlertDialog>
                      <div scAlertDialogHeader>
                        <h2 scAlertDialogTitle>Delete this account?</h2>
                        <p scAlertDialogDescription>
                          {{ user.email }}, with their notes and files. This can't be undone.
                        </p>
                      </div>
                      <div scAlertDialogFooter>
                        <button scAlertDialogCancel>Cancel</button>
                        <button scAlertDialogAction variant="destructive" (click)="remove()">Delete</button>
                      </div>
                    </div>
                  </ng-template>
                </div>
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
  readonly user = input.required<UserWithRole | undefined>();
  readonly changed = output<void>();
  readonly closed = output<void>();
  private readonly roles = computed(() => this.user()?.role?.split(',') ?? []);
  protected readonly isAdmin = computed(() => this.roles().includes('admin'));
  protected readonly sessions = resource({
    params: () => this.user()?.id,
    loader: async ({ params: userId }) => (await authClient.admin.listUserSessions({ userId })).data?.sessions ?? [],
  });

  protected readonly ban = form(signal({ reason: '', days: '' }), {
    submission: {
      action: async (field) => {
        const { reason, days } = field().value();
        await this.run('is banned', (userId) =>
          authClient.admin.banUser({
            userId,
            banReason: reason || undefined,
            banExpiresIn: days ? Number(days) * DAY : undefined,
          }),
        );
        field().reset({ reason: '', days: '' });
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
          await this.run('has a new password', (userId) => authClient.admin.setUserPassword({ userId, newPassword }));
          field().reset({ password: '' });
        },
      },
    },
  );
  private readonly toaster = inject(ScToaster);
  private readonly session = inject(Session);
  private readonly router = inject(Router);

  protected setAdmin(admin: boolean): Promise<void> {
    const others = this.roles().filter((role) => role !== 'admin');
    const role = admin ? [...others, 'admin'] : others.length ? others : ['user'];
    return this.run(admin ? 'is an admin' : 'is no longer an admin', (userId) =>
      authClient.admin.setRole({ userId, role: role as 'admin'[] }),
    );
  }

  protected unban(): Promise<void> {
    return this.run('can log in again', (userId) => authClient.admin.unbanUser({ userId }));
  }

  protected end(sessionToken: string): Promise<void> {
    return this.run('is logged out there', () => authClient.admin.revokeUserSession({ sessionToken }));
  }

  protected remove(): Promise<void> {
    return this.run('is deleted', (userId) => authClient.admin.removeUser({ userId }));
  }

  /** This browser's session becomes theirs; the frame has the way back. */
  protected async actAs(): Promise<void> {
    const problem = refusal(await authClient.admin.impersonateUser({ userId: this.user()!.id }));
    if (problem) {
      this.toaster.show({ variant: 'error', title: problem });
      return;
    }
    await this.session.load();
    await this.router.navigateByUrl('/');
  }

  private async run(done: string, call: (userId: string) => Promise<Parameters<typeof refusal>[0]>): Promise<void> {
    const { id, email } = this.user()!;
    const problem = refusal(await call(id));
    this.toaster.show(
      problem ? { variant: 'error', title: problem } : { variant: 'success', title: `${email} ${done}` },
    );
    if (problem) return;
    this.sessions.reload();
    this.changed.emit();
  }
}
