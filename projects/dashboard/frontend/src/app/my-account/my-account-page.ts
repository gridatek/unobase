import { booleanAttribute, Component, input } from '@angular/core';

import { DeleteAccount } from './delete-account';
import { EmailAddress } from './email-address';
import { LoginProviders } from './login-providers';
import { Passkeys } from './passkeys';
import { Password } from './password';
import { Profile } from './profile';
import { Sessions } from './sessions';
import { TwoFactor } from './two-factor';

/** The user's own account (docs/auth/account.md), with Better Auth's client. */
@Component({
  selector: 'app-my-account-page',
  imports: [DeleteAccount, EmailAddress, LoginProviders, Passkeys, Password, Profile, Sessions, TwoFactor],
  template: `
    <h1 class="text-2xl font-semibold tracking-tight">My account</h1>
    <div class="flex w-full max-w-2xl flex-col gap-6">
      <app-profile />
      <app-email-address [linkRefused]="!!error() && !linking()" />
      <app-password />
      <app-two-factor />
      <app-passkeys />
      <app-login-providers [refused]="linking() ? error() : undefined" />
      <app-sessions />
      <app-delete-account />
    </div>
  `,
  host: { class: 'contents' },
})
export default class MyAccountPage {
  /** From the address: the link of an email that was wrong or too old, or a login provider that isn't linked. */
  readonly error = input<string>();
  readonly linking = input(false, { transform: booleanAttribute });
}
