/** Every login provider of Better Auth (docs/auth/social-login.md, "Providers"), from the settings. No network, no database. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig, type LoginProviders, OAUTH_PROVIDERS } from '@unobase/core/internal';
import { TEST_SETTINGS } from '@unobase/testing/settings';
import { socialProviderList, socialProviders as builtIn } from 'better-auth/social-providers';

import { providerList, socialProviders as optionsOf } from '../src/providers.ts';

/** What a provider needs besides its client. */
const MORE: Record<string, Record<string, string>> = {
  microsoft: { tenant: 'common' },
  cognito: { domain: 'shop.auth.eu-west-1.amazoncognito.com', region: 'eu-west-1', 'user-pool-id': 'eu-west-1_abc' },
  paypal: { environment: 'sandbox' },
  salesforce: { environment: 'production' },
};

const socialProviders = (providers: LoginProviders) => optionsOf({ providers, requireVerifiedEmail: false });
const providersOf = (settings: Record<string, string>) => loadConfig({ ...TEST_SETTINGS, ...settings }).auth.providers;

function settingsOf(id: string): Record<string, string> {
  const values: Record<string, string> = { 'client-id': `${id}-client`, 'client-secret': 'secret', ...MORE[id] };
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [`auth.providers.${id}.${key}`, value]));
}

test("every provider Better Auth has is one of ours: a new one it adds must be added to core's login-providers.ts", () => {
  assert.deepEqual([...Object.keys(OAUTH_PROVIDERS), 'apple'].sort(), [...socialProviderList].sort());
});

for (const id of Object.keys(OAUTH_PROVIDERS)) {
  test(`${id}: from its settings to its login page`, async () => {
    const providers = providersOf(settingsOf(id));
    assert.deepEqual(providerList(providers).map((p) => p.id), [id]);
    const options = (socialProviders(providers) as Record<string, unknown>)[id];
    const provider = (builtIn as unknown as Record<string, (options: unknown) => any>)[id]!(options);
    const started = await provider.createAuthorizationURL({
      state: 'the-state',
      codeVerifier: 'x'.repeat(64),
      redirectURI: `https://api.example.com/api/auth/callback/${id}`,
    });
    const url: URL = started instanceof URL ? started : started.url;
    assert.equal(url.protocol, 'https:');
    assert.ok(decodeURIComponent(url.href).includes(`${id}-client`), `the client id: ${url.href}`);
    assert.ok(url.href.includes('the-state'), url.href);
  });
}

test('the settings of one provider reach it', () => {
  const at = (settings: Record<string, string>) => socialProviders(providersOf(settings)) as Record<string, any>;
  assert.equal(at({ ...settingsOf('microsoft'), 'auth.providers.microsoft.tenant': 'organizations' }).microsoft.tenantId, 'organizations');
  assert.equal(at(settingsOf('cognito')).cognito.userPoolId, 'eu-west-1_abc');
  assert.equal(at({ ...settingsOf('paypal'), 'auth.providers.paypal.environment': 'live' }).paypal.environment, 'live');
  assert.equal('issuer' in at(settingsOf('gitlab')).gitlab, false);
  assert.equal(at({ ...settingsOf('gitlab'), 'auth.providers.gitlab.issuer': 'https://git.example.com' }).gitlab.issuer, 'https://git.example.com');
  assert.equal(at(settingsOf('tiktok')).tiktok.clientKey, 'tiktok-client');
});

test('the buttons: the well-known ones first, the others by name, the OpenID Connect one last', () => {
  const all = ['zoom', 'discord', 'linkedin', 'facebook', 'google'].map(settingsOf);
  const providers = providersOf({
    ...Object.assign({}, ...all),
    'auth.providers.oidc.issuer': 'https://sso.example.com',
    'auth.providers.oidc.client-id': 'id',
    'auth.providers.oidc.client-secret': 'secret',
    'auth.providers.oidc.name': 'Acme SSO',
  });
  assert.deepEqual(providerList(providers), [
    { id: 'google', name: 'Google' },
    { id: 'facebook', name: 'Facebook' },
    { id: 'discord', name: 'Discord' },
    { id: 'linkedin', name: 'LinkedIn' },
    { id: 'zoom', name: 'Zoom' },
    { id: 'oidc', name: 'Acme SSO' },
  ]);
});
