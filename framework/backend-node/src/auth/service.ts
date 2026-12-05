import type { UnobaseConfig } from '../config.ts';
import type { CurrentUser } from '../context.ts';
import type { Db, TransactionSql } from '../db.ts';
import { ApiError } from '../errors.ts';
import { hashPassword, MAX_PASSWORD_BYTES, verifyPassword } from './passwords.ts';
import { hashToken, newToken } from './tokens.ts';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MIN_PASSWORD_LENGTH = 8;

/** How long the links sent by email work, in hours (docs/authentication.md). */
const VERIFY_EMAIL_HOURS = 24;
const RESET_PASSWORD_HOURS = 1;
/** At most one email of each kind per user in this time (seconds): no flooding someone's inbox. */
const EMAIL_INTERVAL_SECONDS = 60;

type Purpose = 'verify_email' | 'reset_password';

export interface Session {
  user: CurrentUser;
  /** Null after a signup when UB_AUTH_REQUIRE_VERIFIED_EMAIL is on: no session before the email is confirmed. */
  token: string | null;
}

interface UserRow {
  id: string;
  email: string;
  email_verified_at: Date | null;
  /** The user's roles (ub_auth.user_roles), sorted; left out where they don't matter. */
  roles?: string[];
}

const userOf = (row: UserRow): CurrentUser => ({
  id: row.id,
  email: row.email,
  emailVerified: row.email_verified_at !== null,
  roles: row.roles ?? [],
});

/**
 * Email + password authentication with server-side sessions stored in `ub_auth.sessions`, email verification and
 * password reset (AuthService.java). Session tokens and the tokens of the links sent by email are random; only their
 * SHA-256 hash is stored.
 */
export class AuthService {
  readonly #db: Db;
  readonly #sessionDays: number;
  readonly #requireVerifiedEmail: boolean;
  readonly #appUrl: string;
  readonly #logoutListeners: ((tokenHash: string) => void)[] = [];
  #dummyHash: Promise<string> | undefined;

  constructor(db: Db, auth: UnobaseConfig['auth'], appUrl: string) {
    this.#db = db;
    this.#sessionDays = auth.sessionDays;
    this.#requireVerifiedEmail = auth.requireVerifiedEmail;
    this.#appUrl = appUrl;
  }

  /** Creates the account and sends the verification email, in one transaction; then a session, unless one must wait. */
  async signup(email: unknown, password: unknown): Promise<Session> {
    const normalized = normalizeEmail(email);
    const valid = validatePassword(password);
    const hash = await hashPassword(valid);

    const user = await this.#db.asSystem(async (sql) => {
      const [row] = await sql<UserRow[]>`
        INSERT INTO ub_auth.users (email, password_hash)
        VALUES (${normalized}, ${hash})
        ON CONFLICT (email) DO NOTHING
        RETURNING id, email, email_verified_at`;
      if (!row) {
        throw new ApiError(409, 'email_taken', 'An account with this email already exists');
      }
      await this.#sendLink(sql, row.id, row.email, 'verify_email');
      return userOf(row);
    });
    return { user, token: this.#requireVerifiedEmail ? null : await this.#createSession(user.id) };
  }

  async login(email: unknown, password: unknown): Promise<Session> {
    const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const [found] = await this.#db.sql<(UserRow & { password_hash: string })[]>`
      SELECT u.id, u.email, u.email_verified_at, u.password_hash, array(SELECT r.role FROM ub_auth.user_roles r WHERE r.user_id = u.id ORDER BY r.role) AS roles
      FROM ub_auth.users u WHERE u.email = ${normalized}`;

    const candidate = typeof password === 'string' ? password : '';
    // Always run the hash check, so response time does not reveal whether the email exists.
    const matches = await verifyPassword(candidate, found?.password_hash ?? (await this.#dummy()));
    if (!found || !matches) {
      throw new ApiError(401, 'invalid_credentials', 'Invalid email or password');
    }
    const user = userOf(found);
    if (this.#requireVerifiedEmail && !user.emailVerified) {
      throw new ApiError(403, 'email_not_verified', 'Confirm your email address first: open the link we sent you');
    }
    return { user, token: await this.#createSession(found.id) };
  }

  /** The user of a valid, unexpired session token, or null. */
  async findSession(token: string | null): Promise<CurrentUser | null> {
    if (!token || token.trim() === '') {
      return null;
    }
    const [row] = await this.#db.sql<UserRow[]>`
      SELECT u.id, u.email, u.email_verified_at, array(SELECT r.role FROM ub_auth.user_roles r WHERE r.user_id = u.id ORDER BY r.role) AS roles
      FROM ub_auth.sessions s
      JOIN ub_auth.users u ON u.id = s.user_id
      WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now()`;
    return row ? userOf(row) : null;
  }

  async logout(token: string | null): Promise<void> {
    if (!token || token.trim() === '') {
      return;
    }
    const tokenHash = hashToken(token);
    await this.#db.sql`DELETE FROM ub_auth.sessions WHERE token_hash = ${tokenHash}`;
    this.#loggedOut([tokenHash]);
  }

  /** `POST /auth/verify-email`: the link of the verification email. Works once; the user needn't be logged in. */
  async verifyEmail(token: unknown): Promise<CurrentUser> {
    return this.#db.asSystem(async (sql) => {
      const link = await this.#useLink(sql, token, 'verify_email');
      const [row] = await sql<UserRow[]>`
        UPDATE ub_auth.users u SET email_verified_at = coalesce(u.email_verified_at, now())
        WHERE u.id = ${link.user_id} AND u.email = ${link.email}
        RETURNING u.id, u.email, u.email_verified_at, array(SELECT r.role FROM ub_auth.user_roles r WHERE r.user_id = u.id ORDER BY r.role) AS roles`;
      if (!row) {
        throw invalidLink(); // the address changed since the link was sent
      }
      return userOf(row);
    });
  }

  /** `POST /auth/resend-verification`: another verification email for the logged-in user. */
  async resendVerification(user: CurrentUser): Promise<void> {
    await this.#db.asSystem(async (sql) => {
      const [row] = await sql<UserRow[]>`SELECT id, email, email_verified_at FROM ub_auth.users WHERE id = ${user.id}`;
      if (!row) {
        throw ApiError.unauthorized();
      }
      if (row.email_verified_at !== null) {
        throw new ApiError(409, 'already_verified', 'Your email address is already confirmed');
      }
      if (!(await this.#sendLink(sql, row.id, row.email, 'verify_email'))) {
        throw new ApiError(429, 'too_many_requests', 'An email was just sent: wait a minute before asking again');
      }
    });
  }

  /**
   * `POST /auth/forgot-password`: a reset link by email, if an account has this address. Always succeeds, so the
   * answer doesn't tell whether the address has an account; at most one email a minute per account.
   */
  async forgotPassword(email: unknown): Promise<void> {
    const normalized = normalizeEmail(email);
    await this.#db.asSystem(async (sql) => {
      const [row] = await sql<
        UserRow[]
      >`SELECT id, email, email_verified_at FROM ub_auth.users WHERE email = ${normalized}`;
      if (row) {
        await this.#sendLink(sql, row.id, row.email, 'reset_password');
      }
    });
  }

  /**
   * `POST /auth/reset-password`: the link of the reset email, with the new password. Works once. Logs out every session
   * of the account, and confirms the address (the link proved the user reads it).
   */
  async resetPassword(token: unknown, password: unknown): Promise<void> {
    const valid = validatePassword(password);
    const hash = await hashPassword(valid);
    const sessions = await this.#db.asSystem(async (sql) => {
      const link = await this.#useLink(sql, token, 'reset_password');
      await sql`
        UPDATE ub_auth.users
        SET password_hash = ${hash},
            email_verified_at = coalesce(email_verified_at, CASE WHEN email = ${link.email} THEN now() END)
        WHERE id = ${link.user_id}`;
      await sql`DELETE FROM ub_auth.tokens WHERE user_id = ${link.user_id} AND purpose = 'reset_password'`;
      return sql<
        { token_hash: string }[]
      >`DELETE FROM ub_auth.sessions WHERE user_id = ${link.user_id} RETURNING token_hash`;
    });
    this.#loggedOut(sessions.map((s) => s.token_hash));
  }

  /** Called after a logout with the SHA-256 of the session token (the realtime streams of that session close). */
  onLogout(listener: (tokenHash: string) => void): void {
    this.#logoutListeners.push(listener);
  }

  /**
   * Creates a link token and sends its email (SQL: ub_auth.send_verification_email / ub_auth.send_password_reset_email), in
   * the caller's transaction. False, sending nothing, when one was sent less than a minute ago.
   */
  async #sendLink(sql: TransactionSql, userId: string, email: string, purpose: Purpose): Promise<boolean> {
    // One link request at a time per user: two at once can't both pass the check below.
    await sql`SELECT 1 FROM ub_auth.users WHERE id = ${userId} FOR UPDATE`;
    await sql`DELETE FROM ub_auth.tokens WHERE user_id = ${userId} AND expires_at <= now()`;
    const [recent] = await sql`
      SELECT 1 FROM ub_auth.tokens
      WHERE user_id = ${userId} AND purpose = ${purpose}
        AND created_at > now() - make_interval(secs => ${EMAIL_INTERVAL_SECONDS})`;
    if (recent) {
      return false;
    }
    const token = newToken();
    const hours = purpose === 'verify_email' ? VERIFY_EMAIL_HOURS : RESET_PASSWORD_HOURS;
    await sql`
      INSERT INTO ub_auth.tokens (token_hash, user_id, purpose, email, expires_at)
      VALUES (${hashToken(token)}, ${userId}, ${purpose}, ${email}, now() + make_interval(hours => ${hours}))`;
    if (purpose === 'verify_email') {
      const link = `${this.#appUrl}/verify-email?token=${token}`;
      await sql`SELECT ub_auth.send_verification_email(${userId}, ${email}, ${link})`;
    } else {
      const link = `${this.#appUrl}/reset-password?token=${token}`;
      await sql`SELECT ub_auth.send_password_reset_email(${userId}, ${email}, ${link})`;
    }
    return true;
  }

  /** Uses up a link token: its user and address, or `400 invalid_token` (unknown, already used or expired). */
  async #useLink(sql: TransactionSql, token: unknown, purpose: Purpose): Promise<{ user_id: string; email: string }> {
    if (typeof token !== 'string' || token.trim() === '') {
      throw invalidLink();
    }
    const [link] = await sql<{ user_id: string; email: string; valid: boolean }[]>`
      DELETE FROM ub_auth.tokens WHERE token_hash = ${hashToken(token)} AND purpose = ${purpose}
      RETURNING user_id, email, expires_at > now() AS valid`;
    if (!link?.valid) {
      throw invalidLink();
    }
    return link;
  }

  async #createSession(userId: string): Promise<string> {
    const token = newToken();
    await this.#db.sql`
      INSERT INTO ub_auth.sessions (user_id, token_hash, expires_at)
      VALUES (${userId}, ${hashToken(token)}, now() + make_interval(days => ${this.#sessionDays}))`;
    return token;
  }

  #loggedOut(tokenHashes: string[]): void {
    for (const tokenHash of tokenHashes) {
      for (const listener of this.#logoutListeners) {
        listener(tokenHash);
      }
    }
  }

  #dummy(): Promise<string> {
    return (this.#dummyHash ??= hashPassword('unobase-dummy-password'));
  }
}

function invalidLink(): ApiError {
  return ApiError.badRequest('invalid_token', 'This link is invalid or has expired');
}

function normalizeEmail(email: unknown): string {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!EMAIL.test(normalized)) {
    throw ApiError.badRequest('invalid_email', 'A valid email address is required');
  }
  return normalized;
}

function validatePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw ApiError.badRequest('weak_password', `The password must have at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw ApiError.badRequest('password_too_long', `The password must be at most ${MAX_PASSWORD_BYTES} bytes`);
  }
  return password;
}
