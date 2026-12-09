import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';

import { appleClientSecret } from '../../auth/src/apple.ts';
import { localRedirectUris, providerList } from '../../auth/src/better-auth.ts';
import { frontendPath } from '../../auth/src/routes.ts';

test("Apple's client secret: an ES256 JWT from the team, for the Services ID, valid less than 6 months", () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const now = Date.UTC(2026, 11, 6);
  const jwt = appleClientSecret(
    { clientId: 'com.example.web', teamId: 'TEAM123', keyId: 'KEY123', privateKey: pem },
    now,
  );
  const [header, claims, signature] = jwt.split('.') as [string, string, string];
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
  assert.deepEqual(decode(header), { alg: 'ES256', kid: 'KEY123' });
  const body = decode(claims);
  assert.deepEqual(
    [body.iss, body.sub, body.aud, body.iat],
    ['TEAM123', 'com.example.web', 'https://appleid.apple.com', now / 1000],
  );
  assert.ok(body.exp - body.iat <= 180 * 24 * 60 * 60);
  const valid = verify(
    'sha256',
    Buffer.from(`${header}.${claims}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  assert.ok(valid);
});

test('back to the frontend: a path only, never another site', () => {
  assert.equal(frontendPath('/projects?tab=2#x'), '/projects?tab=2#x');
  for (const redirect of [undefined, '', 'projects', '//evil.example', '/\\evil.example', 'https://evil.example']) {
    assert.equal(frontendPath(redirect), '/', String(redirect));
  }
});

test('the login buttons: the providers that are on, in a fixed order, the OpenID Connect one by its name', () => {
  const app = { clientId: 'id', clientSecret: 'secret' };
  assert.deepEqual(providerList({}), []);
  assert.deepEqual(
    providerList({ github: app, google: app, oidc: { ...app, issuer: 'https://sso.example.com', name: 'Acme SSO' } }),
    [
      { id: 'google', name: 'Google' },
      { id: 'github', name: 'GitHub' },
      { id: 'oidc', name: 'Acme SSO' },
    ],
  );
});

test("the login server's http://localhost redirect URIs: in the local environment only, dev mode or not", () => {
  const local = localRedirectUris({ environment: 'local' });
  assert.ok(local, 'local');
  for (const uri of ['http://localhost:10108/', 'http://127.0.0.1:10108/']) assert.equal(local(new URL(uri)), true, uri);
  assert.equal(local(new URL('http://shop.example.com/')), false, 'another host');
  // Debugging another environment in dev mode doesn't loosen OAuth there.
  for (const environment of ['staging', 'production', 'qa-eu']) {
    assert.equal(localRedirectUris({ environment }), undefined, environment);
  }
});
