import { randomUUID } from 'node:crypto';

import { ApiError, type CurrentUser, type Db, type UnobaseConfig } from '@unobase/core';
import { createDriverPool, type DriverSql, type FoundSession, sessionKey, type Sessions } from '@unobase/core/internal';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError } from 'better-auth/api';

import { type BetterAuth, createBetterAuth } from './better-auth.ts';
import { checkTables } from './plugins.ts';

/**
 * Better Auth (docs/auth/better-auth.md) in the backend: the session of each request, what other features hear about (a session
 * ended, a user deleted), and what the login server needs besides. The endpoints are Better Auth's own.
 */
export class AuthService implements Sessions {
  readonly #db: Db;
  /** Better Auth's own pool: postgres.js' own types (Date), which it expects; the project's values are Temporal. */
  readonly #driver: DriverSql;
  readonly #auth: BetterAuth;
  /** The login server's issuer, as in its tokens and discovery document: the backend's URL + /auth. */
  readonly #issuer: string;
  readonly #logoutListeners: ((key: string) => void)[] = [];
  #userDelete: (userId: string) => Promise<() => Promise<void>> = async () => async () => {};

  constructor(db: Db, config: UnobaseConfig, plugins: readonly BetterAuthPlugin[] = []) {
    this.#db = db;
    this.#issuer = `${config.backendUrl}/auth`;
    this.#driver = createDriverPool(config.db);
    const events = {
      loggedOut: (token: string) => {
        for (const listener of this.#logoutListeners) listener(sessionKey(token));
      },
      userDelete: (userId: string) => this.#userDelete(userId),
    };
    this.#auth = createBetterAuth(this.#driver, config, db, events, plugins);
  }

  /** No start without the tables of the project's plugins (docs/auth/plugins.md). */
  async checkTables(): Promise<void> {
    await checkTables(this.#auth.options);
  }

  /** Closes Better Auth's pool (the feature's stop). */
  async close(): Promise<void> {
    await this.#driver.end();
  }

  /** Called with the key ({@link sessionKey}) of each session that ends: its realtime connections close. */
  onLogout(listener: (key: string) => void): void {
    this.#logoutListeners.push(listener);
  }

  /** What to do when a user is deleted, outside the database ({@link SessionEvents.userDelete}). */
  onUserDelete(work: (userId: string) => Promise<() => Promise<void>>): void {
    this.#userDelete = work;
  }

  /** The user of a valid session token, and whether the session passed a second step (docs/auth/two-factor.md); or null. */
  async session(token: string | null, { renew = false }: { renew?: boolean } = {}): Promise<FoundSession | null> {
    if (!token || token.trim() === '') return null;
    let found;
    try {
      found = await this.#auth.api.getSession({
        headers: new Headers({ authorization: `Bearer ${token}` }),
        query: { disableRefresh: !renew },
        returnHeaders: true,
      });
    } catch (e) {
      // Ended meanwhile. Anything else (the database doesn't answer) isn't a logout.
      if (e instanceof APIError && e.status === 'UNAUTHORIZED') return null;
      throw e;
    }
    if (!found.response) return null;
    const { session, user } = found.response as {
      session: { twoFactor?: boolean | null };
      user: Omit<CurrentUser, 'twoFactor'> & { twoFactorEnabled?: boolean | null };
    };
    return {
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        name: user.name,
        image: user.image ?? null,
        roles: user.roles,
        twoFactor: user.twoFactorEnabled === true,
      },
      twoFactor: session.twoFactor === true,
      tokenRoles: null,
      // Better Auth sets its cookie again when it extends the session.
      renewed: found.headers.getSetCookie().length > 0,
    };
  }

  /**
   * Token mode's one-time code (docs/auth/social-login.md): for the session a provider login just opened (its token, from
   * the session cookie), a code valid one minute, exchanged by the client at `POST /auth/one-time-token/verify`.
   * Null without a valid session.
   */
  async oneTimeCode(token: string | null): Promise<string | null> {
    if (!token || token.trim() === '' || !(await this.session(token))) {
      return null;
    }
    const { token: code } = await this.#auth.api.generateOneTimeToken({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    return code;
  }

  /** The Better Auth instance, for what today's endpoints don't cover. */
  get betterAuth(): BetterAuth {
    return this.#auth;
  }

  /**
   * The login server (docs/auth/login-server.md), at startup: its signing key, made now if there is none. Better Auth would
   * make it at the first token, once per request racing for it: tokens signed with keys the apps haven't fetched yet.
   * Under a lock, so that instances starting together make one.
   */
  async startLoginServer(): Promise<void> {
    await this.#db.asSystem(async (sql) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('ub.jwks'))`;
      await this.#auth.api.getJwks();
    });
  }

  /** The login server: the apps of other companies the user allowed on the consent page (docs/auth/login-server.md). */
  async consents(userId: string): Promise<{ clientId: string; name: string; scopes: string[]; allowedAt: string }[]> {
    const rows = await this.#db.asSystem(
      (sql) => sql<{ client_id: string; name: string | null; scopes: string[] | string; allowed_at: Temporal.Instant }[]>`
        SELECT c.client_id, c.name, cs.scopes, cs.created_at AS allowed_at
        FROM ub.oauth_consents cs JOIN ub.oauth_clients c ON c.client_id = cs.client_id
        WHERE cs.user_id = ${userId}
        ORDER BY lower(coalesce(c.name, c.client_id))`,
    );
    return rows.map((row) => ({
      clientId: row.client_id,
      name: row.name ?? row.client_id,
      // Better Auth stores the list as a JSON string in the jsonb column.
      scopes: (typeof row.scopes === 'string' ? JSON.parse(row.scopes) : row.scopes) as string[],
      allowedAt: row.allowed_at.toString(),
    }));
  }

  /**
   * The login server: takes back what the user allowed an app. It must ask again at the next login, and its refresh
   * tokens stop working. An app with a back-channel logout URI is told at once (a logout token naming the user: its
   * tokens for them are refused from now on); without one, its access tokens end with their lifetime (5 minutes, or its
   * API's access_token_seconds, ub.register_client).
   */
  async withdrawConsent(userId: string, clientId: string): Promise<void> {
    const found = await this.#db.asSystem(async (sql) => {
      const deleted = await sql`
        DELETE FROM ub.oauth_consents WHERE user_id = ${userId} AND client_id = ${clientId} RETURNING id`;
      if (deleted.length === 0) return null;
      await sql`
        UPDATE ub.oauth_refresh_tokens SET revoked = now()
        WHERE user_id = ${userId} AND client_id = ${clientId} AND revoked IS NULL`;
      const [client] = await sql<{ uri: string | null }[]>`
        SELECT backchannel_logout_uri AS uri FROM ub.oauth_clients WHERE client_id = ${clientId} AND NOT disabled`;
      return { backchannel: client?.uri ?? null };
    });
    if (!found) {
      throw ApiError.notFound('This app has no access to your account');
    }
    if (found.backchannel) await this.#backchannelLogout(found.backchannel, clientId, userId);
  }

  /**
   * A back-channel logout token for one app (OIDC Back-Channel Logout 1.0), naming the user rather than a session:
   * signed with the login server's key, as Better Auth's at the end of a session, posted once (5 seconds at most). A
   * failure is logged, never the user's: their access is taken back here either way.
   */
  async #backchannelLogout(uri: string, clientId: string, userId: string): Promise<void> {
    const iat = Math.floor(Date.now() / 1000);
    try {
      const { token } = await this.#auth.api.signJWT({
        body: {
          payload: {
            iss: this.#issuer,
            aud: clientId,
            sub: userId,
            iat,
            exp: iat + 120,
            jti: randomUUID(),
            events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
          },
        },
      });
      const response = await fetch(uri, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ logout_token: token }),
        signal: AbortSignal.timeout(5000),
        redirect: 'manual',
      });
      if (response.status !== 200 && response.status !== 204) {
        console.warn(`Unobase: back-channel logout to ${clientId} (access taken back) answered ${response.status}`);
      }
    } catch (e) {
      console.warn(`Unobase: back-channel logout to ${clientId} (access taken back) failed: ${(e as Error).message}`);
    }
  }
}
