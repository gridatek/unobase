import { Component, input, resource, signal } from '@angular/core';
import { ScButton } from '@semantic-components/ui';

import { authClient, refusal, unobase } from '../clients';
import { Problem } from '../layout/problem';

/** The login providers that are on (docs/auth/social-login.md). */
export async function loginProviders(): Promise<{ id: string; name: string }[]> {
  const config = await unobase.authConfig();
  return config.mode === 'default' ? config.providers : [];
}

/** What the address says (`?error=<code>`) when a provider, or the backend after it, refused. */
const PROBLEMS: Record<string, string> = {
  access_denied: 'Login cancelled.',
  account_not_linked:
    'An account already uses this email address. Log in to it as you usually do, and confirm its address if you never did. ' +
    "If this provider doesn't say that the address is yours, it can't open the account.",
  unable_to_link_account: "This provider doesn't say that your email address is yours: it can't be linked.",
  email_does_not_match: "Your email address there isn't the one here.",
  account_already_linked_to_different_user: 'This login already opens another account.',
  email_not_found: 'The provider gave no email address: an account needs one.',
  email_not_verified: 'Confirm your email address with the link we sent you, then log in again.',
  state_mismatch: 'This login took too long, or started in another browser. Try again.',
  oauth_provider_not_found: "This provider doesn't answer: try again later.",
  BANNED_USER: 'This account is banned.',
};

export const providerProblem = (code: string | undefined): string =>
  code ? (PROBLEMS[code] ?? `This login didn't work (${code}).`) : '';

/** A button per provider: the page leaves for the provider's, and comes back logged in, with an account made if needed. */
@Component({
  selector: 'app-provider-buttons',
  imports: [Problem, ScButton],
  template: `
    @if (providers.hasValue()) {
      @for (provider of providers.value(); track provider.id) {
        <button scButton type="button" variant="outline" (click)="continueWith(provider.id)">
          Continue with {{ provider.name }}
        </button>
      }
    }
    <app-problem [text]="problem() || providers.error()?.message" />
  `,
  host: { class: 'contents' },
})
export class ProviderButtons {
  /** The page to open then. */
  readonly returnTo = input<string>();
  protected readonly providers = resource({ loader: loginProviders });
  protected readonly problem = signal('');

  protected async continueWith(provider: string): Promise<void> {
    const callbackURL = this.returnTo() ?? '/';
    this.problem.set(refusal(await authClient.signIn.social({ provider, callbackURL, errorCallbackURL: '/login' })));
  }
}
