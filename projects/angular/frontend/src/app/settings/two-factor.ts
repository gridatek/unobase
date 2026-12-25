import { Component, inject, signal } from '@angular/core';
import { form, FormRoot, minLength, required } from '@angular/forms/signals';
import { ScBadge, ScButton, ScFieldGroup } from '@semantic-components/ui';
import { ScQrCode } from '@semantic-components/ui/qr-code';

import { authClient, refusal } from '../clients';
import { CodeField } from '../layout/code-field';
import { Problem } from '../layout/problem';
import { Session } from '../session';
import { PasswordDialog } from './password-dialog';
import { Section } from './section';

/** A code asked after the password (docs/auth/two-factor.md): on, off, and the recovery codes. */
@Component({
  selector: 'app-two-factor',
  imports: [CodeField, FormRoot, PasswordDialog, Problem, ScBadge, ScButton, ScFieldGroup, ScQrCode, Section],
  template: `
    <app-section
      name="Two-factor authentication"
      description="Your password, then a code from an app on your phone: a stolen password isn't enough."
    >
      @if (recoveryCodes(); as codes) {
        <p class="text-sm">
          Keep these recovery codes somewhere safe: without your phone, each logs you in once. They are shown only now.
        </p>
        <ul class="grid grid-cols-2 gap-2 font-mono text-sm">
          @for (code of codes; track code) {
            <li>{{ code }}</li>
          }
        </ul>
        <button scButton class="self-start" (click)="recoveryCodes.set(undefined)">I kept them</button>
      } @else if (setup(); as setup) {
        <p class="text-sm">Scan this with your authenticator app, or type the key in it. Then give the code it shows.</p>
        <svg scQrCode aria-label="QR code for your authenticator app" [value]="setup.uri"></svg>
        <code class="text-sm break-all" data-testid="two-factor-key">{{ setup.key }}</code>
        <form [formRoot]="checking">
          <div scFieldGroup>
            <app-code-field [field]="checking.code" />
            <app-problem [text]="problem()" />
            <div class="flex gap-2">
              <button scButton type="submit" [disabled]="checking().submitting()">Turn it on</button>
              <button scButton type="button" variant="outline" (click)="cancel()">Cancel</button>
            </div>
          </div>
        </form>
      } @else {
        <div class="flex flex-wrap items-center gap-2">
          @if (session.user()?.twoFactorEnabled) {
            <span scBadge>On</span>
            <app-password-dialog
              label="New recovery codes"
              heading="New recovery codes"
              description="The old ones stop working."
              [action]="newCodes"
            />
            <app-password-dialog
              label="Turn it off"
              heading="Turn two-factor authentication off"
              description="Your password alone will log you in."
              [action]="turnOff"
            />
          } @else {
            <span scBadge variant="outline">Off</span>
            <app-password-dialog
              label="Turn it on"
              heading="Turn two-factor authentication on"
              description="You need an authenticator app on your phone."
              [action]="setUp"
            />
          }
        </div>
      }
    </app-section>
  `,
})
export class TwoFactor {
  protected readonly session = inject(Session);
  protected readonly setup = signal<{ uri: string; key: string; recoveryCodes: string[] } | undefined>(undefined);
  protected readonly recoveryCodes = signal<string[] | undefined>(undefined);
  protected readonly problem = signal('');
  /** The first code of the app: it has the key, so two-factor can be on. */
  protected readonly checking = form(
    signal({ code: '' }),
    (path) => {
      required(path.code, { message: 'The code is needed' });
      minLength(path.code, 6, { message: 'All 6 digits are needed' });
    },
    {
      submission: {
        action: async (field) => {
          this.problem.set(refusal(await authClient.twoFactor.verifyTotp(field().value())));
          if (this.problem()) return;
          this.recoveryCodes.set(this.setup()!.recoveryCodes);
          this.cancel();
          await this.session.load();
        },
      },
    },
  );

  protected readonly setUp = async (password: string): Promise<string> => {
    const answer = await authClient.twoFactor.enable({ password });
    if (answer.data?.method === 'totp') {
      const { totpURI: uri, backupCodes: recoveryCodes } = answer.data;
      this.setup.set({ uri, key: new URL(uri).searchParams.get('secret')!, recoveryCodes });
    }
    return refusal(answer);
  };

  protected readonly newCodes = async (password: string): Promise<string> => {
    const answer = await authClient.twoFactor.generateBackupCodes({ password });
    this.recoveryCodes.set(answer.data?.backupCodes);
    return refusal(answer);
  };

  protected readonly turnOff = async (password: string): Promise<string> => {
    const problem = refusal(await authClient.twoFactor.disable({ password }));
    if (!problem) await this.session.load();
    return problem;
  };

  protected cancel(): void {
    this.setup.set(undefined);
    this.problem.set('');
    this.checking().reset({ code: '' });
  }
}
