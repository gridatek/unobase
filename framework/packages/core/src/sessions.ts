import type { CurrentUser } from './context.ts';

/** A request's session: its user, and what SQL needs to know about it. */
export interface FoundSession {
  user: CurrentUser;
  /** The session passed a second step: a two-factor code or a passkey login (docs/auth/two-factor.md). */
  twoFactor: boolean;
  /**
   * External mode (docs/auth/external-auth.md): the roles of the token, which SQL reads instead of `ub_auth.user_roles`.
   * Null in default mode.
   */
  tokenRoles: string[] | null;
}

/**
 * Finds the session of a token: default mode's sessions ({@link AuthService}), or external mode's access tokens
 * ({@link ExternalAuth}). Used by every request, and checked again by realtime connections while they stay open.
 */
export interface Sessions {
  /** The session of a token (Bearer header or session cookie), or null: none, expired or invalid. */
  session(token: string | null): Promise<FoundSession | null>;
}
