import { randomUUID } from 'node:crypto';

import { ApiError, type CurrentUser, type Db, type UnobaseConfig } from '@unobase/core';
import { createDriverPool, type DescribedEndpoints, type DriverSql, type FoundSession, sessionKey, type Sessions } from '@unobase/core/internal';
import type { AuthContext } from 'better-auth';
import { APIError } from 'better-auth/api';

import { type BetterAuth, type BetterAuthParts, createBetterAuth, isBanned, rolesIn, twoFactorMissing } from './better-auth.ts';
import { describeEndpoints } from './endpoints.ts';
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
  /** The login server's issuer, as in its tokens and discovery document: the backend's URL + /api/auth. */
  readonly #issuer: string;
  /** The project's plugins: one may find a request's user without a session (an API key). */
  readonly #hasPlugins: boolean;
  /** The roles that require two-factor (docs/auth/two-factor.md). */
  readonly #twoFactorRoles: readonly string[];
  readonly #logoutListeners: ((key: string) => void)[] = [];

  constructor(db: Db, config: UnobaseConfig, parts: BetterAuthParts) {
    this.#db = db;
    this.#issuer = `${config.backendUrl}/api/auth`;
    this.#hasPlugins = (parts.plugins ?? []).length > 0;
    this.#twoFactorRoles = config.auth.twoFactor?.requiredRoles ?? [];
    this.#driver = createDriverPool(config.db);
    const events = {
      loggedOut: (token: string) => {
        for (const listener of this.#logoutListeners) listener(sessionKey(token));
      },
      consentWithdrawn: (userId: string, clientId: string) => this.#consentWithdrawn(userId, clientId),
    };
    this.#auth = createBetterAuth(this.#driver, config, db, events, parts);
  }

  /** No start without the tables of the project's plugins (docs/auth/plugins.md). */
  async checkTables(): Promise<void> {
    await checkTables(this.#auth.options);
  }

  /** Better Auth's endpoints, for the API's documentation. */
  async describeEndpoints(): Promise<DescribedEndpoints> {
    return describeEndpoints((await this.#auth.$context) as unknown as AuthContext);
  }

  /** Closes Better Auth's pool (the feature's stop). */
  async close(): Promise<void> {
    await this.#driver.end();
  }

  /** Called with the key ({@link sessionKey}) of each session that ends: its realtime connections close. */
  onLogout(listener: (key: string) => void): void {
    this.#logoutListeners.push(listener);
  }

  /**
   * The user of a valid session token, or the one a plugin finds in the request's headers (an API key), and whether the
   * session passed a second step (docs/auth/two-factor.md); or null.
   */
  async session(
    token: string | null,
    { renew = false, headers }: { renew?: boolean; headers?: Headers } = {},
  ): Promise<FoundSession | null> {
    const forPlugins = this.#hasPlugins ? headers : undefined;
    if (!token?.trim() && !forPlugins) return null;
    const given = new Headers(forPlugins);
    // The session is `token`'s, whichever way it came.
    given.delete('cookie');
    given.delete('authorization');
    if (token?.trim()) given.set('authorization', `Bearer ${token}`);
    let found;
    try {
      found = await this.#auth.api.getSession({
        headers: given,
        query: { disableRefresh: !renew },
        returnHeaders: true,
      });
    } catch (e) {
      if (!(e instanceof APIError)) throw e;
      const { code, message } = (e.body ?? {}) as { code?: string; message?: string };
      // Ended meanwhile. Anything else (the database doesn't answer: the same code, a 500) isn't a logout.
      if (e.status === 'UNAUTHORIZED' && code === 'FAILED_TO_GET_SESSION') return null;
      // What a plugin refuses, as its own endpoints do: a wrong API key, or one used too much.
      if (e.statusCode < 500) throw new ApiError(e.statusCode, (code ?? 'refused').toLowerCase(), message ?? e.message);
      throw e;
    }
    if (!found.response) return null;
    const { session, user } = found.response as {
      session: { twoFactor?: boolean | null };
      user: Omit<CurrentUser, 'twoFactor' | 'roles'> & { role?: string | null; twoFactorEnabled?: boolean | null };
    };
    // A ban ends the sessions, not the API keys.
    if (isBanned(user)) return null;
    return {
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        name: user.name,
        image: user.image ?? null,
        roles: rolesIn(user.role),
        twoFactor: user.twoFactorEnabled === true,
      },
      twoFactor: session.twoFactor === true,
      twoFactorMissing: twoFactorMissing(user, session, this.#twoFactorRoles),
      tokenRoles: null,
      // Better Auth sets its cookie again when it extends the session. No headers at all for a plugin's user.
      renewed: ((found.headers as Headers | undefined)?.getSetCookie().length ?? 0) > 0,
    };
  }

  /**
   * Token mode's one-time code (docs/auth/social-login.md): for the session a provider login just opened (its token, from
   * its session cookie), a code valid one minute, exchanged by the client at `POST /api/auth/one-time-token/verify`.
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
   * Under a lock, so that instances starting together make one. Read too: with another `auth.secret`, no app could log in.
   */
  async startLoginServer(): Promise<void> {
    await this.#db.asSystem(async (sql) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('ub.jwks'))`;
      await this.#auth.api.signJWT({ body: { payload: {} } }).catch((e: unknown) => {
        throw new Error(
          `Unobase: can't read the login server's signing key: auth.secret isn't the one it was made with. Put that one back, or delete the key (DELETE FROM ub.jwks) for a new one: ${(e as Error).message}`,
        );
      });
    });
  }

  /**
   * The login server: the user takes back what they allowed an app (Better Auth's `/oauth2/delete-consent`). It asks again
   * at the next login; its refresh tokens stop working now. An app with a back-channel logout URI is told at once (a
   * logout token naming the user: its tokens for them are refused from now on); without one, its access tokens end with
   * their lifetime (5 minutes, or its API's access_token_seconds, ub.register_client).
   */
  async #consentWithdrawn(userId: string, clientId: string): Promise<void> {
    const [client] = await this.#db.asSystem(async (sql) => {
      // Nor the last answer again (REFRESH_AGAIN_SECONDS).
      await sql`
        UPDATE ub.oauth_refresh_tokens SET revoked = coalesce(revoked, now()), rotation_replay_response = NULL
        WHERE user_id = ${userId} AND client_id = ${clientId}`;
      return sql<{ uri: string | null }[]>`
        SELECT backchannel_logout_uri AS uri FROM ub.oauth_clients WHERE client_id = ${clientId} AND NOT disabled`;
    });
    if (client?.uri) await this.#backchannelLogout(client.uri, clientId, userId);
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
