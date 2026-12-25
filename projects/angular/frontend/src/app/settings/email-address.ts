import { Component, inject, input, linkedSignal, signal } from '@angular/core';
import { email, form, FormField, FormRoot, required } from '@angular/forms/signals';
import { ScBadge, ScButton, ScField, ScFieldErrors, ScFieldGroup, ScInput, ScLabel } from '@semantic-components/ui';

import { authClient, refusal } from '../clients';
import { Problem } from '../layout/problem';
import { Session } from '../session';
import { Section } from './section';

/** Where the links of these emails come back: this page. */
const callbackURL = '/settings';

/** The user's address (docs/auth/account.md, "The email address"). */
@Component({
  selector: 'app-email-address',
  imports: [
    FormField,
    FormRoot,
    Problem,
    ScBadge,
    ScButton,
    ScField,
    ScFieldErrors,
    ScFieldGroup,
    ScInput,
    ScLabel,
    Section,
  ],
  template: `
    <app-section name="Email address" description="What you log in with, and where we write to you.">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-sm">{{ session.user()?.email }}</span>
        @if (session.user()?.emailVerified) {
          <span scBadge variant="secondary">Confirmed</span>
        } @else {
          <span scBadge variant="outline">Not confirmed</span>
          <button scButton variant="link" size="sm" (click)="sendAgain()">Send the link again</button>
        }
      </div>
      <form [formRoot]="changing">
        <div scFieldGroup>
          <div scField>
            <label scLabel>New address</label>
            <input scInput type="email" autocomplete="email" [formField]="changing.newEmail" />
            <div scFieldErrors></div>
          </div>
          <app-problem [text]="problem()" />
          @if (sent()) {
            <p role="status" class="text-sm">{{ sent() }}</p>
          }
          <button scButton type="submit" class="self-start" [disabled]="changing().submitting()">
            Change the address
          </button>
        </div>
      </form>
    </app-section>
  `,
})
export class EmailAddress {
  /** The link that opened the page was refused. */
  readonly linkRefused = input.required<boolean>();
  protected readonly problem = linkedSignal<string>(() =>
    this.linkRefused() ? 'This link is wrong or too old: ask for another one.' : '',
  );
  /** What to do with the email that left. */
  protected readonly sent = signal('');
  protected readonly session = inject(Session);
  protected readonly changing = form(
    signal({ newEmail: '' }),
    (path) => {
      required(path.newEmail, { message: 'The new address is needed' });
      email(path.newEmail, { message: 'This is not an email address' });
    },
    {
      submission: {
        action: async (field) => {
          const { newEmail } = field().value();
          const { email, emailVerified } = this.session.user()!;
          this.answered(
            await authClient.changeEmail({ newEmail, callbackURL }),
            // A confirmed address agrees first; one never confirmed is changed at once.
            emailVerified
              ? `Open the link we sent to ${email}, then the one we send to ${newEmail}.`
              : `Open the link we sent to ${newEmail}.`,
          );
          if (this.problem()) return;
          field().reset({ newEmail: '' });
          await this.session.load();
        },
      },
    },
  );

  protected async sendAgain(): Promise<void> {
    const { email } = this.session.user()!;
    this.answered(await authClient.sendVerificationEmail({ email, callbackURL }), `Open the link we sent to ${email}.`);
  }

  private answered(answer: Parameters<typeof refusal>[0], sent: string): void {
    this.problem.set(refusal(answer));
    this.sent.set(this.problem() ? '' : sent);
  }
}
