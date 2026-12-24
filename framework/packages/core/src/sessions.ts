import type { CurrentUser } from './context.ts';

/** A request's session: its user, and what SQL needs to know about it. */
export interface FoundSession {
  user: CurrentUser;
  /** The session passed a second step: a two-factor code or a passkey login (docs/auth/two-factor.md). */
  twoFactor: boolean;
  /**
   * External mode (docs/auth/external-auth.md): the roles of the token, which SQL reads instead of `ub.user_roles`.
   * Null in default mode.
   */
  tokenRoles: string[] | null;
  /** The session was extended just now ({@link Sessions.session}, `renew`): the browser's cookie must be too. */
  renewed?: boolean;
}

/**
 * Finds the session of a token: default mode's sessions ({@link AuthService}), or external mode's access tokens
 * ({@link ExternalAuth}). Used by every request, and checked again by realtime connections while they stay open.
 */
export interface Sessions {
  /**
   * The session of a token (Bearer header or session cookie), or null: none, expired or invalid. An error when it can't
   * tell (the database doesn't answer): never a logout. `renew`: an active session is extended, once a day.
   */
  session(token: string | null, options?: { renew?: boolean }): Promise<FoundSession | null>;
}
