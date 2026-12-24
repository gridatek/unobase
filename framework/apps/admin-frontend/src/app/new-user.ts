import { Component, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { answer, Api } from './api';

/** A user made by the admin (docs/features/admin.md, "The users"). */
@Component({
  selector: 'app-new-user',
  imports: [FormsModule],
  template: `
    <form class="login" (ngSubmit)="create()">
      <h2>New user</h2>
      <label>Email <input name="email" type="email" [(ngModel)]="email" autocomplete="off" /></label>
      <label>Name <input name="name" [(ngModel)]="name" autocomplete="off" /></label>
      <label>
        Password <input name="password" type="password" [(ngModel)]="password" autocomplete="new-password" />
      </label>
      <p class="muted">Without a password, they choose theirs with "forgot password".</p>
      @if (error()) {
        <p class="bad">{{ error() }}</p>
      }
      <button type="submit">Create</button>
    </form>
  `,
})
export class NewUser {
  /** Made: their address. */
  readonly created = output<string>();
  protected email = '';
  protected name = '';
  protected password = '';
  protected readonly error = signal('');
  private readonly admin = inject(Api).auth.admin;

  protected async create(): Promise<void> {
    const email = this.email.trim();
    try {
      await answer(this.admin.createUser({ email, name: this.name.trim(), password: this.password || undefined }));
      this.created.emit(email);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }
}
