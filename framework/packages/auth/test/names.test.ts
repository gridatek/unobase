import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type BetterAuthPlugin } from 'better-auth';
import { organization } from 'better-auth/plugins';

import { named, withNames } from '../src/names.ts';

/** A plugin's tables and columns, by its own names. */
const namesOf = (plugin: BetterAuthPlugin) =>
  Object.fromEntries(
    Object.entries(withNames(plugin).schema ?? {}).map(([model, { modelName, fields }]) => [
      model,
      [modelName, Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.fieldName]))],
    ]),
  );
const table = (fields: string[] = []) => ({
  fields: Object.fromEntries(fields.map((name) => [name, { type: 'string' as const }])),
});

test("Better Auth's own tables: plural, their columns in snake_case", () => {
  assert.deepEqual(named('rateLimit'), {
    modelName: 'rate_limits',
    fields: { key: 'key', count: 'count', lastRequest: 'last_request' },
  });
  assert.equal(named('session').fields['userId'], 'user_id');
});

test("a plugin's: the same, whatever its names look like", () => {
  const schema = {
    walletAddress: table(['chainId']),
    credential: table(['credentialID', 'requirePKCE']),
    company: table(),
    jwks: table(),
    // One of Better Auth's own: named by its own options, the plugin only adds a column.
    user: table(['phoneNumber']),
  };
  assert.deepEqual(namesOf({ id: 'any', schema }), {
    walletAddress: ['wallet_addresses', { chainId: 'chain_id' }],
    credential: ['credentials', { credentialID: 'credential_id', requirePKCE: 'require_pkce' }],
    company: ['companies', {}],
    jwks: ['jwks', {}],
    user: [undefined, { phoneNumber: 'phone_number' }],
  });
});

test('a name the project gave the plugin is kept', () => {
  const names = namesOf(
    organization({ schema: { organization: { modelName: 'company', fields: { createdAt: 'since' } } } }) as BetterAuthPlugin,
  );
  assert.equal(names['organization']![0], 'company');
  assert.equal((names['organization']![1] as Record<string, string>)['createdAt'], 'since');
  assert.equal(names['member']![0], 'members');
});
