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
  /** The id of the admin who is acting as the user (docs/features/admin.md), or null. */
  impersonatedBy: string | null;
  /** The session was extended just now ({@link Sessions.session}): the cookies (`Set-Cookie`) that extend the browser's. */
  cookies?: readonly string[];
}

/** Who is calling: this session's user, or a visitor. */
export function callerState(session: FoundSession | null): RequestState {
  return {
    user: session?.user ?? null,
    twoFactorPassed: session?.twoFactor ?? false,
    twoFactorMissing: session?.twoFactorMissing ?? false,
    tokenRoles: session?.tokenRoles ?? null,
    impersonatedBy: session?.impersonatedBy ?? null,
  };
}

/**
 * Finds the session of a token: default mode's sessions ({@link AuthService}), or external mode's access tokens
 * ({@link ExternalAuth}). Used by every request, and checked again by realtime connections while they stay open.
 */
export interface Sessions {
  /**
   * The session of a token (Bearer header or session cookie), or null: none, expired or invalid. An error when it can't
   * tell (the database doesn't answer): never a logout. `request`: the headers of the request that has it. An active
   * session is then extended, once a day, and one of Better Auth's plugins may find the user there (an API key:
   * docs/auth/plugins.md); an error when it refuses what they carry.
   */
  session(token: string | null, request?: Headers): Promise<FoundSession | null>;
}
