import { DatePipe } from '@angular/common';
import { Component, inject, resource, signal } from '@angular/core';
import { ScButton, ScInput, ScToaster } from '@semantic-components/ui';

import { answered, authClient, refusal } from '../clients';
import { Problem } from '../layout/problem';
import { Section } from './section';

/** Logging in with a fingerprint, a face or the device's PIN (docs/auth/passwordless.md, "Passkeys"). */
@Component({
  selector: 'app-passkeys',
  imports: [DatePipe, Problem, ScButton, ScInput, Section],
  template: `
    <app-section name="Passkeys" description="Log in with your fingerprint, your face or your device's PIN.">
      @if (passkeys.hasValue()) {
        <ul class="flex flex-col gap-3">
          @for (passkey of passkeys.value(); track passkey.id) {
            <li class="flex flex-wrap items-center gap-2">
              <input
                #name
                scInput
                class="min-w-40 flex-1"
                aria-label="Name"
                [value]="passkey.name ?? ''"
                (change)="rename(passkey.id, name.value)"
              />
              <span class="text-sm text-muted-foreground">Added {{ passkey.createdAt | date: 'mediumDate' }}</span>
              <button
                scButton
                variant="outline"
                size="sm"
                [attr.aria-label]="'Remove ' + passkey.name"
                (click)="remove(passkey.id)"
              >
                Remove
              </button>
            </li>
          } @empty {
            <li class="text-sm text-muted-foreground">No passkey yet</li>
          }
        </ul>
      }
      <app-problem [text]="problem() || passkeys.error()?.message" />
      <button scButton class="self-start" (click)="add()">Add a passkey</button>
    </app-section>
  `,
})
export class Passkeys {
  protected readonly passkeys = resource({
    loader: async () => answered(await authClient.passkey.listUserPasskeys()),
  });
  protected readonly problem = signal('');
  private readonly toaster = inject(ScToaster);

  /** Named after what made it (Windows Hello, a password manager…), when it says. */
  protected add(): Promise<void> {
    return this.run('is added', authClient.passkey.addPasskey());
  }

  protected rename(id: string, name: string): Promise<void> {
    return this.run('is renamed', authClient.passkey.updatePasskey({ id, name }));
  }

  protected remove(id: string): Promise<void> {
    return this.run('is removed', authClient.passkey.deletePasskey({ id }));
  }

  private async run(done: string, answer: Promise<Parameters<typeof refusal>[0]>): Promise<void> {
    this.problem.set(refusal(await answer));
    if (this.problem()) return;
    this.toaster.show({ variant: 'success', title: `Your passkey ${done}` });
    this.passkeys.reload();
  }
}
