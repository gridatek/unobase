import { createPrivateKey, sign } from 'node:crypto';

/** How long the Apple client secret is valid: Apple accepts at most 6 months; it is made again at each start. */
const LIFETIME_SECONDS = 150 * 24 * 60 * 60;

/**
 * Apple's client secret (docs/auth/social-login.md): a JWT signed with the app's key (ES256), from the Services ID
 * (`clientId`), the team and the key id. Apple accepts it for at most 6 months; the backend makes a new one when it
 * starts.
 */
export function appleClientSecret(
  apple: { clientId: string; teamId: string; keyId: string; privateKey: string },
  now = Date.now(),
): string {
  const iat = Math.floor(now / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'ES256', kid: apple.keyId })}.${encode({
    iss: apple.teamId,
    iat,
    exp: iat + LIFETIME_SECONDS,
    aud: 'https://appleid.apple.com',
    sub: apple.clientId,
  })}`;
  const signature = sign('sha256', Buffer.from(input), {
    key: createPrivateKey(apple.privateKey),
    dsaEncoding: 'ieee-p1363',
  });
  return `${input}.${signature.toString('base64url')}`;
}
