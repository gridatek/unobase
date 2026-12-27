import { Component, inject, input, linkedSignal, resource } from '@angular/core';
import { ScButton, ScToaster } from '@semantic-components/ui';

import { loginProviders, providerProblem } from '../account/providers';
import { answered, authClient, refusal } from '../clients';
import { Problem } from '../layout/problem';
import { Section } from './section';

/** The user's accounts at the providers that are on (docs/auth/social-login.md, "Linking accounts"); none is on: nothing. */
@Component({
  selector: 'app-login-providers',
  imports: [Problem, ScButton, Section],
  template: `
    @if (providers.error() || providers.value()?.length) {
      <app-section name="Login providers" description="Log in with an account you have elsewhere.">
        @if (providers.hasValue()) {
          <ul class="flex flex-col gap-3">
            @for (provider of providers.value(); track provider.id) {
              <li class="flex items-center gap-2 text-sm">
                <span class="flex-1">{{ provider.name }}</span>
                @if (provider.accountId; as accountId) {
                  <button
                    scButton
                    variant="outline"
                    size="sm"
                    [attr.aria-label]="'Unlink ' + provider.name"
                    (click)="unlink(accountId)"
                  >
                    Unlink
                  </button>
                } @else {
                  <button scButton size="sm" [attr.aria-label]="'Link ' + provider.name" (click)="link(provider.id)">
                    Link
                  </button>
                }
              </li>
            }
          </ul>
        }
        <app-problem [text]="problem() || providers.error()?.message" />
      </app-section>
    }
  `,
  host: { class: 'contents' },
})
export class LoginProviders {
  /** Back from a provider: why it isn't linked. */
  readonly refused = input.required<string | undefined>();
  protected readonly problem = linkedSignal(() => providerProblem(this.refused()));
  protected readonly providers = resource({
    loader: async () => {
      const [providers, answer] = await Promise.all([loginProviders(), authClient.listAccounts()]);
      const accounts = answered(answer);
      return providers.map((provider) => ({
        ...provider,
        accountId: accounts.find(({ providerId }) => providerId === provider.id)?.id,
      }));
    },
  });
  private readonly toaster = inject(ScToaster);

  /** The page leaves for the provider's, and comes back here. */
  protected async link(provider: string): Promise<void> {
    const back = { callbackURL: '/settings', errorCallbackURL: '/settings?linking' };
    this.problem.set(refusal(await authClient.linkSocial({ provider, ...back })));
  }

  /** The backend refuses the last way to log in. */
  protected async unlink(accountId: string): Promise<void> {
    const answer = await authClient.unlinkAccount({ accountId });
    this.problem.set(
      answer.error?.code === 'SESSION_NOT_FRESH'
        ? 'Log out and in again first: your login is more than a day old.'
        : refusal(answer),
    );
    if (this.problem()) return;
    this.toaster.show({ variant: 'success', title: 'The provider is unlinked' });
    this.providers.reload();
  }
}
