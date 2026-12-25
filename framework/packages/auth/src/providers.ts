import type { UnobaseConfig } from '@unobase/core';
import { type LoginProviders, oauthProviders } from '@unobase/core/internal';
import type { SocialProviders } from 'better-auth/social-providers';

import { appleClientSecret } from './apple.ts';

/** The generic OpenID Connect provider's id (`auth.providers.oidc.*`), used like the built-in ones: `provider: 'oidc'`. */
export const OIDC_PROVIDER = 'oidc';

/** Better Auth's built-in providers, from the settings (the generic OpenID Connect one is a plugin). */
export function socialProviders({
  providers: { google, microsoft, tiktok, apple, oidc: _, ...others },
  requireVerifiedEmail,
}: Pick<UnobaseConfig['auth'], 'providers' | 'requireVerifiedEmail'>): SocialProviders {
  const options = {
    ...others,
    ...(google && { google: { ...google, prompt: 'select_account' } }),
    ...(microsoft && {
      microsoft: { clientId: microsoft.clientId, clientSecret: microsoft.clientSecret, tenantId: microsoft.tenant },
    }),
    ...(tiktok && { tiktok: { clientKey: tiktok.clientId, clientSecret: tiktok.clientSecret } }),
    ...(apple && {
      apple: {
        clientId: apple.clientId,
        clientSecret: appleClientSecret(apple),
        // Whom Apple's own dialog made the token for: the web's Services ID, or the iPhone app.
        audience: [apple.clientId, ...(apple.bundleId ? [apple.bundleId] : [])],
      },
    }),
  };
  // Better Auth has this one per provider: the password's doesn't count for them.
  return Object.fromEntries(
    Object.entries(options).map(([id, option]) => [id, { ...option, requireEmailVerification: requireVerifiedEmail }]),
  );
}

/** The providers that are on, for the login buttons (`GET /api/auth/config`): id and label. */
export function providerList(providers: LoginProviders): { id: string; name: string }[] {
  const names: [string, string][] = oauthProviders().map(([id, { name }]) => [id, name]);
  // Apple's guidelines want its button with the first ones.
  names.splice(2, 0, ['apple', 'Apple']);
  const list = names.filter(([id]) => providers[id as keyof LoginProviders]).map(([id, name]) => ({ id, name }));
  if (providers.oidc) list.push({ id: OIDC_PROVIDER, name: providers.oidc.name });
  return list;
}
