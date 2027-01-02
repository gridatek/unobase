import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ScField, ScLabel, ScSwitch, ScToaster } from '@semantic-components/ui';

import { ConfirmDialog } from '../layout/confirm-dialog';
import { Session } from '../session';
import { adminApi } from './admin-api';

/** Makes a user an admin, or takes it away: Unobase's route, one role at a time. One's own is asked first. */
@Component({
  selector: 'app-admin-switch',
  imports: [ConfirmDialog, ScField, ScLabel, ScSwitch],
  template: `
    <div scField orientation="horizontal">
      <input scSwitch [attr.aria-label]="name()" [checked]="admin()" (checkedChange)="switched($event)" />
      <label scLabel>Admin</label>
    </div>
    <app-confirm-dialog
      heading="Leave the admins?"
      description="You lose these pages now. Only another admin can give them back to you."
      confirm="Leave the admins"
      variant="destructive"
      [open]="leaving()"
      (openChange)="closeLeaving()"
      (confirmed)="set(false)"
    />
  `,
})
export class AdminSwitch {
  readonly user = input.required<{ id: string; email: string }>();
  readonly roles = input.required<string[]>();
  /** Where "Admin" alone doesn't say whose. */
  readonly name = input<string>();
  /** The roles they have now. */
  readonly changed = output<string[]>();
  private readonly isAdmin = computed(() => this.roles().includes('admin'));
  /** As it is asked, then as it is. */
  protected readonly admin = linkedSignal(() => this.isAdmin());
  protected readonly leaving = signal(false);
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly toaster = inject(ScToaster);

  protected switched(admin: boolean): void {
    this.admin.set(admin);
    if (!admin && this.isMine()) this.leaving.set(true);
    else void this.set(admin);
  }

  protected closeLeaving(): void {
    this.leaving.set(false);
    this.admin.set(this.isAdmin());
  }

  protected async set(admin: boolean): Promise<void> {
    const user = this.user();
    const mine = this.isMine();
    try {
      const { roles } = await adminApi.setRole(user.id, 'admin', admin);
      this.toaster.show({ variant: 'success', title: `${user.email} ${admin ? 'is an admin' : 'is no longer an admin'}` });
      this.changed.emit(roles);
    } catch (e) {
      this.toaster.show({ variant: 'error', title: (e as Error).message });
      this.admin.set(this.isAdmin());
      return;
    }
    if (!mine) return;
    await this.session.load();
    await this.router.navigateByUrl('/');
  }

  private isMine(): boolean {
    return this.user().id === this.session.user()?.id;
  }
}
