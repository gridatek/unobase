import type { CurrentUser } from './context.ts';
import type { RequestState } from './http/context.ts';

/** A request's session: its user, and what SQL needs to know about it. */
export interface FoundSession {
  user: CurrentUser;
  /** The session passed a second step: a two-factor code or a passkey login (docs/auth/two-factor.md). */
  twoFactor: boolean;
  /**
   * It hasn't, and one of its user's roles requires it (`auth.two-factor.required-roles`): it reaches nothing but what
   * gets it there.
   */
  twoFactorMissing: boolean;
  /**
   * External mode (docs/auth/external-auth.md): the roles of the token, which SQL reads instead of `ub.users.role`.
   * Null in default mode.
   */
  tokenRoles: string[] | null;
  /** The session was extended just now ({@link Sessions.session}, `renew`): the browser's cookie must be too. */
  renewed?: boolean;
}

/** Who is calling: this session's user, or a visitor. */
export function callerState(session: FoundSession | null): RequestState {
  return {
    user: session?.user ?? null,
    twoFactorPassed: session?.twoFactor ?? false,
    twoFactorMissing: session?.twoFactorMissing ?? false,
    tokenRoles: session?.tokenRoles ?? null,
  };
}

/**
 * Finds the session of a token: default mode's sessions ({@link AuthService}), or external mode's access tokens
 * ({@link ExternalAuth}). Used by every request, and checked again by realtime connections while they stay open.
 */
export interface Sessions {
  /**
   * The session of a token (Bearer header or session cookie), or null: none, expired or invalid. An error when it can't
   * tell (the database doesn't answer): never a logout. `renew`: an active session is extended, once a day. `headers`:
   * the request's, where one of Better Auth's plugins may find the user (an API key: docs/auth/plugins.md); an error when
   * it refuses what they carry.
   */
  session(token: string | null, options?: { renew?: boolean; headers?: Headers }): Promise<FoundSession | null>;
}
