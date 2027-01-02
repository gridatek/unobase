/**
 * External mode (docs/auth/external-auth.md): a login server (Keycloak, any OpenID Connect provider) has the accounts, and
 * the backend accepts its access tokens. Each token is checked here, without asking the login server: its signature
 * (the server's public keys, from its discovery document), issuer, audience and expiry. Its user gets a local copy in
 * `ub.users`, so the project's SQL (foreign keys, jobs, emails) works as in default mode.
 *
 * Back-channel logout: the login server tells `POST /api/auth/backchannel-logout` when one of its sessions ends. The session
 * (`sid`) is kept in `ub.ended_sessions`, every instance hears of it (NOTIFY), and its tokens are refused at once.
 */
import { ApiError, type CurrentUser, type Db, type Sql, type TransactionSql } from '@unobase/core';
import { type ExternalAuthSettings, type FoundSession, logError as log, type Sessions } from '@unobase/core/internal';
import { createRemoteJWKSet, errors, type JWTPayload, jwtVerify } from 'jose';

import { rolesIn } from './rules.ts';

/** The provider of the users' copies in `ub.accounts`; `accountId` is the token's `sub`. */
const EXTERNAL_PROVIDER = 'external';
/** Seconds of clock difference with the login server allowed on `exp`, `nbf` and `iat`. */
const CLOCK_TOLERANCE = 5;
/** How long an ended session's tokens stay refused: longer than any access token lives. */
const ENDED_SECONDS = 24 * 60 * 60;
/** The oldest logout token accepted, in seconds. */
const LOGOUT_TOKEN_MAX_AGE = 10 * 60;
/** What a logout token says (OpenID Connect Back-Channel Logout 1.0). */
const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
/** Every instance hears of an ended session on this channel. */
const ENDED_CHANNEL = 'unobase_auth_ended';
/** Signed with a key pair, never with a shared secret: the keys are public. */
const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'];

/** A session of the login server that ended: by its id (`sid`), or every session of a user (`sub`) until `endedAt`. */
interface Ended {
  sid: string | null;
  sub: string | null;
  /** Seconds since 1970. */
  endedAt: number;
  expiresAt: number;
}

/** What a token says of its user, and their copy keeps. */
interface Person {
  email: string;
  name: string;
  emailVerified: boolean;
}
interface Copy extends Person {
  id: string;
  role: string | null;
}

export class ExternalAuth implements Sessions {
  readonly #db: Db;
  readonly #settings: ExternalAuthSettings;
  #issuer: string | null = null;
  #keys: ReturnType<typeof createRemoteJWKSet> | null = null;
  /** Ended sessions: `sid` → when its entry expires (seconds). */
  readonly #endedSids = new Map<string, number>();
  /** Users logged out everywhere: `sub` → tokens issued until then are refused, and when the entry expires. */
  readonly #endedSubjects = new Map<string, { endedAt: number; expiresAt: number }>();
  readonly #onEnded: (() => void)[] = [];
  #unlisten: (() => Promise<void>) | undefined;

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
    // use (a Unobase login server in Docker, docs/auth/login-server.md) gives its keys under its issuer.
    let jwks = document.jwks_uri;
    if (document.issuer !== this.#settings.issuer && jwks.startsWith(`${document.issuer}/`)) {
      jwks = this.#settings.issuer + jwks.slice(document.issuer.length);
    }
    // Cached; fetched again when a token names a key it doesn't have (the server rotated its keys).
    this.#keys = createRemoteJWKSet(new URL(jwks), { timeoutDuration: 10_000 });
    // Sessions ended by back-channel logout: those still remembered, then each new one, from any instance.
    const listener = await this.#db.sql.listen(
      ENDED_CHANNEL,
      (payload) => {
        try {
          this.#remember(JSON.parse(payload) as Ended);
        } catch {
          return;
        }
        this.#ended();
      },
      // Also after the listening connection reconnects: what ended meanwhile.
      () => void this.#load().then(() => this.#ended(), logError),
    );
    this.#unlisten = () => listener.unlisten();
    await this.#load();
  }

  /** Stops listening for ended sessions. */
  async stop(): Promise<void> {
    await this.#unlisten?.().catch(() => undefined);
    this.#unlisten = undefined;
  }

  /** Called when a session of the login server ended, here or on another instance: its connections should close. */
  onSessionsEnded(listener: () => void): void {
    this.#onEnded.push(listener);
  }

  /**
   * `POST /api/auth/backchannel-logout`: the login server's logout token, a JWT it signed for this app (`aud`: one of its
   * clients), naming the session that ended (`sid`) or the user (`sub`). Its tokens are refused from now on, by every
   * instance. 400 `invalid_request` when the token isn't one.
   */
  async backchannelLogout(token: unknown): Promise<void> {
    if (typeof token !== 'string' || token === '' || this.#keys === null || this.#settings.clientId === '') {
      throw ApiError.badRequest('invalid_request', 'A logout token is required');
    }
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.#keys, {
        issuer: this.#issuer!,
        audience: [this.#settings.clientId, ...this.#settings.otherClientIds],
        clockTolerance: CLOCK_TOLERANCE,
        algorithms: ALGORITHMS,
        requiredClaims: ['iat'],
        maxTokenAge: LOGOUT_TOKEN_MAX_AGE,
      }));
    } catch (e) {
      if (e instanceof errors.JWTClaimValidationFailed && e.claim === 'aud') {
        console.warn(
          `Unobase: refused the login server's logout of the client ${e.payload.aud}: if it is one of this project's frontends', write it there: apps.<name>.auth-client-id`,
        );
      }
      throw ApiError.badRequest('invalid_request', 'Invalid logout token');
    }
    const events = payload['events'];
    const sid = typeof payload['sid'] === 'string' && payload['sid'] !== '' ? payload['sid'] : null;
    const sub = typeof payload.sub === 'string' && payload.sub !== '' ? payload.sub : null;
    if (
      typeof events !== 'object' ||
      events === null ||
      typeof (events as Record<string, unknown>)[LOGOUT_EVENT] !== 'object' ||
      'nonce' in payload ||
      (sid === null && sub === null)
    ) {
      throw ApiError.badRequest('invalid_request', 'Not a logout token');
    }
    const ended: Ended = {
      sid,
      sub: sid === null ? sub : null,
      endedAt: payload.iat!,
      expiresAt: Math.floor(Date.now() / 1000) + ENDED_SECONDS,
    };
    await this.#db.asSystem(async (sql) => {
      await sql`DELETE FROM ub.ended_sessions WHERE expires_at < now()`;
      await sql`
        INSERT INTO ub.ended_sessions (sid, subject, ended_at, expires_at)
        VALUES (${ended.sid}, ${ended.sub}, to_timestamp(${ended.endedAt}), to_timestamp(${ended.expiresAt}))`;
      await sql`SELECT pg_notify(${ENDED_CHANNEL}, ${JSON.stringify(ended)})`;
    });
    this.#remember(ended);
    this.#ended();
  }

  /** The ended sessions not expired yet, from the database. */
  async #load(): Promise<void> {
    const rows = await this.#db.asSystem(
      (sql) => sql<{ sid: string | null; subject: string | null; ended_at: number; expires_at: number }[]>`
        SELECT sid, subject, extract(epoch FROM ended_at)::float8 AS ended_at,
               extract(epoch FROM expires_at)::float8 AS expires_at
        FROM ub.ended_sessions WHERE expires_at > now()`,
    );
    for (const row of rows) {
      this.#remember({ sid: row.sid, sub: row.subject, endedAt: row.ended_at, expiresAt: row.expires_at });
    }
  }

  #remember(ended: Ended): void {
    const now = Date.now() / 1000;
    for (const [sid, expiresAt] of this.#endedSids) if (expiresAt <= now) this.#endedSids.delete(sid);
    for (const [sub, entry] of this.#endedSubjects) if (entry.expiresAt <= now) this.#endedSubjects.delete(sub);
    if (ended.sid) {
      this.#endedSids.set(ended.sid, ended.expiresAt);
    } else if (ended.sub) {
      const known = this.#endedSubjects.get(ended.sub);
      if (!known || known.endedAt < ended.endedAt) {
        this.#endedSubjects.set(ended.sub, { endedAt: ended.endedAt, expiresAt: ended.expiresAt });
      }
    }
  }

  #ended(): void {
    for (const listener of this.#onEnded) {
      try {
        listener();
      } catch (e) {
        logError(e);
      }
    }
  }

  /** A token of a session that ended, or of a user logged out everywhere after it was issued. */
  #isEnded(payload: JWTPayload): boolean {
    const sid = payload['sid'];
    if (typeof sid === 'string' && this.#endedSids.has(sid)) return true;
    const subject = payload.sub ? this.#endedSubjects.get(payload.sub) : undefined;
    return subject !== undefined && (payload.iat ?? 0) <= subject.endedAt;
  }

  /** The tokens' issuer, as browsers reach the login server: for the frontend (`GET /api/auth/config`). */
  get issuer(): string {
    if (this.#issuer === null) throw new Error('ExternalAuth: start() first');
    return this.#issuer;
  }

  /** What the frontend needs to log in (`GET /api/auth/config`). */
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
    if (this.#isEnded(payload)) {
      return null; // the login server ended its session (back-channel logout)
    }
    const email = typeof payload['email'] === 'string' ? payload['email'].trim().toLowerCase() : '';
    if (email === '') {
      return null; // a user needs an email address: the login server must put it in the token (scope `email`)
    }
    const person: Person = {
      email,
      name: typeof payload['name'] === 'string' ? payload['name'] : '',
      emailVerified: payload['email_verified'] === true,
    };
    const copy = await this.#copy(payload.sub!, person, payload.iat ?? 0);
    const { rolesClaim } = this.#settings;
    const tokenRoles = rolesClaim ? rolesOf(payload, rolesClaim) : null;
    const user: CurrentUser = {
      ...person,
      id: copy.id,
      image: null,
      roles: tokenRoles ?? rolesIn(copy.role),
      twoFactor: false,
    };
    return { user, twoFactor: false, twoFactorMissing: false, tokenRoles, impersonatedBy: null };
  }

  /** The user's copy, with their role in this app: made, or updated, when the token says otherwise. */
  async #copy(sub: string, person: Person, issuedAt: number): Promise<Copy> {
    const known = await findCopy(this.#db.sql, sub);
    if (known && isUpToDate(known, person)) return known;
    const { email, name, emailVerified } = person;
    return this.#db.asSystem(async (sql) => {
      // One request at a time per user: the first calls of a user may come together.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`${EXTERNAL_PROVIDER}:${sub}`}))`;
      const copy = await findCopy(sql, sub);
      if (copy && isUpToDate(copy, person)) return copy;
      // The login server gave the address to another account since: the copy that has it keeps the rest. Not with a
      // token from before that copy: the address was still this user's then.
      await sql`
        UPDATE ub.users u
        SET email = u.id || '@external.placeholder.invalid', email_verified = false, updated_at = now()
        FROM ub.accounts a
        WHERE u.email = ${email} AND a.user_id = u.id AND a.provider_id = ${EXTERNAL_PROVIDER} AND a.account_id <> ${sub}
          AND date_trunc('second', u.updated_at) <= to_timestamp(${issuedAt})`;
      try {
        if (copy) {
          await sql`
            UPDATE ub.users
            SET email = ${email}, name = ${name}, email_verified = ${emailVerified}, updated_at = now()
            WHERE id = ${copy.id}`;
          return copy;
        }
        const [created] = await sql<Copy[]>`
          INSERT INTO ub.users (email, name, email_verified, role)
          VALUES (${email}, ${name}, ${emailVerified}, 'user')
          RETURNING id, email, name, email_verified AS "emailVerified", role`;
        await sql`
          INSERT INTO ub.accounts (user_id, provider_id, account_id, updated_at)
          VALUES (${created!.id}, ${EXTERNAL_PROVIDER}, ${sub}, now())`;
        return created!;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') {
          throw new ApiError(409, 'email_taken', 'This email address belongs to another user of this app');
        }
        throw e;
      }
    });
  }
}

async function findCopy(sql: Sql | TransactionSql, sub: string): Promise<Copy | undefined> {
  const [copy] = await sql<Copy[]>`
    SELECT u.id, u.email, u.name, u.email_verified AS "emailVerified", u.role
    FROM ub.accounts a JOIN ub.users u ON u.id = a.user_id
    WHERE a.provider_id = ${EXTERNAL_PROVIDER} AND a.account_id = ${sub}`;
  return copy;
}

const isUpToDate = (copy: Copy, { email, name, emailVerified }: Person): boolean =>
  copy.email === email && copy.name === name && copy.emailVerified === emailVerified;

/** The roles at a dotted path of the token (`realm_access.roles`): its strings, sorted, without duplicates. */
function rolesOf(payload: JWTPayload, claim: string): string[] {
  let value: unknown = payload;
  for (const key of claim.split('.')) {
    value = value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  }
  if (typeof value === 'string') value = [value];
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((role): role is string => typeof role === 'string' && role !== ''))].sort();
}

const logError = (e: unknown): void => log('back-channel logout', e);
