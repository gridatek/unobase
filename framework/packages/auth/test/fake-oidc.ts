/**
 * A fake OpenID Connect provider for the tests (docs/auth/social-login.md, "Tests"): discovery, keys, authorize, token and
 * userinfo, on a local port. `authorize` logs in the user given to `next()` at once and sends the browser back with a
 * code; the token endpoint checks the client, the redirect address and PKCE, and signs an ID token (RS256).
 * `accessToken()` signs access tokens as a login server does for external mode (docs/auth/external-auth.md).
 */
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeUser {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

interface Grant {
  user: FakeUser;
  clientId: string;
  redirectUri: string;
  nonce: string | undefined;
  challenge: string | undefined;
}

export class FakeOidcProvider {
  readonly clientId = 'unobase-test';
  readonly clientSecret = 'unobase-test-secret';
  #server: Server | undefined;
  #issuer = '';
  #next: FakeUser | null = null;
  readonly #grants = new Map<string, Grant>();
  readonly #tokens = new Map<string, FakeUser>();
  readonly #keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly #kid = randomBytes(8).toString('hex');

  get issuer(): string {
    return this.#issuer;
  }

  /** The user the next authorize request logs in. Null: the user cancels (`error=access_denied`). */
  next(user: FakeUser | null): void {
    this.#next = user;
  }

  async start(): Promise<void> {
    this.#server = createServer((req, res) => {
      void this.#handle(req.method ?? 'GET', new URL(req.url ?? '/', this.#issuer), req, res);
    });
    await new Promise<void>((resolve) => this.#server!.listen(0, '127.0.0.1', resolve));
    this.#issuer = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.#server?.close(resolve));
  }

  async #handle(
    method: string,
    url: URL,
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
  ): Promise<void> {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: this.#issuer,
        authorization_endpoint: `${this.#issuer}/authorize`,
        token_endpoint: `${this.#issuer}/token`,
        userinfo_endpoint: `${this.#issuer}/userinfo`,
        jwks_uri: `${this.#issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'email', 'profile'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/jwks') {
      const jwk = this.#keys.publicKey.export({ format: 'jwk' });
      return json(200, { keys: [{ ...jwk, kid: this.#kid, use: 'sig', alg: 'RS256' }] });
    }
    if (url.pathname === '/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri') ?? '';
      const back = new URL(redirectUri);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      if (this.#next === null) {
        back.searchParams.set('error', 'access_denied');
      } else {
        const code = randomBytes(16).toString('hex');
        this.#grants.set(code, {
          user: this.#next,
          clientId: url.searchParams.get('client_id') ?? '',
          redirectUri,
          nonce: url.searchParams.get('nonce') ?? undefined,
          challenge: url.searchParams.get('code_challenge') ?? undefined,
        });
        back.searchParams.set('code', code);
      }
      res.writeHead(302, { location: back.toString() }).end();
      return;
    }
    if (url.pathname === '/token' && method === 'POST') {
      const form = new URLSearchParams(await readBody(req));
      let clientId = form.get('client_id');
      let secret = form.get('client_secret');
      const basic = req.headers.authorization;
      if (basic?.startsWith('Basic ')) {
        const [id, pass] = Buffer.from(basic.slice(6), 'base64').toString().split(':');
        clientId = decodeURIComponent(id ?? '');
        secret = decodeURIComponent(pass ?? '');
      }
      const grant = this.#grants.get(form.get('code') ?? '');
      this.#grants.delete(form.get('code') ?? '');
      const verifier = form.get('code_verifier') ?? '';
      if (
        !grant ||
        clientId !== this.clientId ||
        secret !== this.clientSecret ||
        grant.redirectUri !== form.get('redirect_uri') ||
        (grant.challenge !== undefined && createHash('sha256').update(verifier).digest('base64url') !== grant.challenge)
      ) {
        return json(400, { error: 'invalid_grant' });
      }
      const accessToken = randomBytes(16).toString('hex');
      this.#tokens.set(accessToken, grant.user);
      const now = Math.floor(Date.now() / 1000);
      return json(200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: this.#jwt({
          iss: this.#issuer,
          aud: this.clientId,
          iat: now,
          exp: now + 300,
          ...(grant.nonce && { nonce: grant.nonce }),
          ...grant.user,
        }),
      });
    }
    if (url.pathname === '/userinfo') {
      const user = this.#tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
      return user ? json(200, user) : json(401, { error: 'invalid_token' });
    }
    json(404, { error: 'not_found' });
  }

  /**
   * An access token of this issuer for external mode: `iss`, `iat` and `exp` (in 5 minutes) unless given. `key`:
   * `unknown` signs with a key the server doesn't publish; `hs256` with a shared secret (the public key's text), as an
   * attacker would try.
   */
  accessToken(claims: Record<string, unknown>, key: 'own' | 'unknown' | 'hs256' = 'own'): string {
    const now = Math.floor(Date.now() / 1000);
    const payload = { iss: this.#issuer, iat: now, exp: now + 300, ...claims };
    if (key === 'hs256') {
      const input = `${encode({ alg: 'HS256', typ: 'JWT', kid: this.#kid })}.${encode(payload)}`;
      const secret = this.#keys.publicKey.export({ format: 'pem', type: 'spki' });
      return `${input}.${createHmac('sha256', secret).update(input).digest('base64url')}`;
    }
    if (key === 'unknown') {
      const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const input = `${encode({ alg: 'RS256', typ: 'JWT', kid: 'unknown-key' })}.${encode(payload)}`;
      return `${input}.${sign('sha256', Buffer.from(input), other.privateKey).toString('base64url')}`;
    }
    return this.#jwt(payload);
  }

  #jwt(claims: object): string {
    const input = `${encode({ alg: 'RS256', typ: 'JWT', kid: this.#kid })}.${encode(claims)}`;
    return `${input}.${sign('sha256', Buffer.from(input), this.#keys.privateKey).toString('base64url')}`;
  }
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
