/**
 * External mode (docs/external-auth.md): a login server (Keycloak, any OpenID Connect provider) has the accounts, and
 * the backend accepts its access tokens. Each token is checked here, without asking the login server: its signature
 * (the server's public keys, from its discovery document), issuer, audience and expiry. Its user gets a local copy in
 * `ub_auth.users`, so the project's SQL (foreign keys, jobs, emails) works as in default mode.
 */
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from 'jose';

import type { ExternalAuthSettings } from '../config.ts';
import type { CurrentUser } from '../context.ts';
import type { Db } from '../db.ts';
import { ApiError } from '../errors.ts';
import type { FoundSession, Sessions } from './sessions.ts';

/** The provider of the users' copies in `ub_auth.accounts`; `account_id` is the token's `sub`. */
export const EXTERNAL_PROVIDER = 'external';
/** Users whose copy is known to be up to date, per backend instance. */
const CACHED_USERS = 10_000;
/** Seconds of clock difference with the login server allowed on `exp`, `nbf` and `iat`. */
const CLOCK_TOLERANCE = 5;
/** Signed with a key pair, never with a shared secret: the keys are public. */
const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'];

/** What the copy keeps of a user, to see when the token says otherwise. */
interface Copy {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

export class ExternalAuth implements Sessions {
  readonly #db: Db;
  readonly #settings: ExternalAuthSettings;
  #issuer: string | null = null;
  #keys: ReturnType<typeof createRemoteJWKSet> | null = null;
  /** `sub` → the user's copy; least recently used first. */
  readonly #users = new Map<string, Copy>();

  constructor(db: Db, settings: ExternalAuthSettings) {
    this.#db = db;
    this.#settings = settings;
  }

  /**
   * Reads the login server's discovery document: its issuer (the tokens' `iss`) and where its keys are. The backend
   * doesn't start without it.
   */
  async start(): Promise<void> {
    const url = `${this.#settings.issuer}/.well-known/openid-configuration`;
    let document: { issuer?: unknown; jwks_uri?: unknown };
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      document = (await response.json()) as typeof document;
    } catch (e) {
      throw new Error(`Unobase: can't read the login server's discovery document at ${url}: ${(e as Error).message}`);
    }
    if (typeof document.issuer !== 'string' || typeof document.jwks_uri !== 'string') {
      throw new Error(`Unobase: the discovery document at ${url} has no issuer or jwks_uri`);
    }
    this.#issuer = document.issuer;
    // The keys at the address the backend reaches the server at: a login server that knows only the address browsers
    // use (a Unobase login server in Docker, docs/login-server.md) gives its keys under its issuer.
    let jwks = document.jwks_uri;
    if (document.issuer !== this.#settings.issuer && jwks.startsWith(`${document.issuer}/`)) {
      jwks = this.#settings.issuer + jwks.slice(document.issuer.length);
    }
    // Cached; fetched again when a token names a key it doesn't have (the server rotated its keys).
    this.#keys = createRemoteJWKSet(new URL(jwks), { timeoutDuration: 10_000 });
  }

  /** The tokens' issuer, as browsers reach the login server: for the frontend (`GET /auth/config`). */
  get issuer(): string {
    if (this.#issuer === null) throw new Error('ExternalAuth: start() first');
    return this.#issuer;
  }

  /** What the frontend needs to log in (`GET /auth/config`). */
  get frontendConfig(): { mode: 'external'; issuer: string; clientId: string; audience: string; scope: string } {
    return {
      mode: 'external',
      issuer: this.issuer,
      clientId: this.#settings.clientId,
      audience: this.#settings.audience,
      scope: this.#settings.scope,
    };
  }

  async session(token: string | null): Promise<FoundSession | null> {
    if (!token || this.#keys === null) {
      return null;
    }
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.#keys, {
        issuer: this.#issuer!,
        audience: this.#settings.audience,
        clockTolerance: CLOCK_TOLERANCE,
        algorithms: ALGORITHMS,
        requiredClaims: ['sub', 'exp'],
      }));
    } catch {
      return null; // invalid, expired, for another app, or the keys can't be read: not logged in
    }
    const email = typeof payload['email'] === 'string' ? payload['email'].trim().toLowerCase() : '';
    if (email === '') {
      return null; // a user needs an email address: the login server must put it in the token (scope `email`)
    }
    const copy = await this.#copy({
      sub: payload.sub!,
      email,
      name: typeof payload['name'] === 'string' ? payload['name'] : '',
      emailVerified: payload['email_verified'] === true,
    });
    const roles = rolesOf(payload, this.#settings.rolesClaim);
    const user: CurrentUser = { id: copy.id, email, emailVerified: copy.emailVerified, roles, twoFactor: false };
    return { user, twoFactor: false, tokenRoles: roles };
  }

  /** The user's copy: from memory when nothing changed, else created or updated in the database. */
  async #copy(token: { sub: string; email: string; name: string; emailVerified: boolean }): Promise<Copy> {
    const known = this.#users.get(token.sub);
    if (
      known &&
      known.email === token.email &&
      known.name === token.name &&
      known.emailVerified === token.emailVerified
    ) {
      this.#users.delete(token.sub);
      this.#users.set(token.sub, known); // most recently used last
      return known;
    }
    const id = await this.#db.asSystem(async (sql) => {
      // One request at a time per user: the first calls of a user may come together.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`${EXTERNAL_PROVIDER}:${token.sub}`}))`;
      const [row] = await sql<{ id: string; email: string; name: string; email_verified: boolean }[]>`
        SELECT u.id, u.email, u.name, u.email_verified
        FROM ub_auth.accounts a JOIN ub_auth.users u ON u.id = a.user_id
        WHERE a.provider_id = ${EXTERNAL_PROVIDER} AND a.account_id = ${token.sub}`;
      try {
        if (!row) {
          const [created] = await sql<{ id: string }[]>`
            INSERT INTO ub_auth.users (email, name, email_verified)
            VALUES (${token.email}, ${token.name}, ${token.emailVerified})
            RETURNING id`;
          await sql`
            INSERT INTO ub_auth.accounts (user_id, provider_id, account_id)
            VALUES (${created!.id}, ${EXTERNAL_PROVIDER}, ${token.sub})`;
          return created!.id;
        }
        if (row.email !== token.email || row.name !== token.name || row.email_verified !== token.emailVerified) {
          await sql`
            UPDATE ub_auth.users
            SET email = ${token.email}, name = ${token.name}, email_verified = ${token.emailVerified}, updated_at = now()
            WHERE id = ${row.id}`;
        }
        return row.id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') {
          // The address is another user's here: a login server account changed to it, or a user made before.
          throw new ApiError(409, 'email_taken', 'This email address belongs to another user of this app');
        }
        throw e;
      }
    });
    const entry: Copy = { id, email: token.email, name: token.name, emailVerified: token.emailVerified };
    this.#users.delete(token.sub);
    this.#users.set(token.sub, entry);
    if (this.#users.size > CACHED_USERS) {
      this.#users.delete(this.#users.keys().next().value!);
    }
    return entry;
  }
}

/** The roles at a dotted path of the token (`realm_access.roles`): its strings, sorted, without duplicates. */
export function rolesOf(payload: JWTPayload, claim: string): string[] {
  if (claim === '') return [];
  let value: unknown = payload;
  for (const key of claim.split('.')) {
    value = value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  }
  if (typeof value === 'string') value = [value];
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((role): role is string => typeof role === 'string' && role !== ''))].sort();
}
