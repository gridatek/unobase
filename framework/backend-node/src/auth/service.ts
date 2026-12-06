import { APIError } from 'better-auth/api';

import type { UnobaseConfig } from '../config.ts';
import type { CurrentUser } from '../context.ts';
import type { Db, Sql, TransactionSql } from '../db.ts';
import { ApiError } from '../errors.ts';
import { type BetterAuth, PASSKEY_CHALLENGE, createBetterAuth } from './better-auth.ts';
import { hashToken, newToken, sessionKey } from './tokens.ts';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MIN_PASSWORD_LENGTH = 8;
/** The longest password accepted, in characters (Better Auth's limit). */
export const MAX_PASSWORD_LENGTH = 128;

/** How long the verification link works, in hours (docs/authentication.md). The reset link: 1 hour. */
const VERIFY_EMAIL_HOURS = 24;
/** At most one email of each kind per user in this time (seconds): no flooding someone's inbox. */
const EMAIL_INTERVAL_SECONDS = 60;

const VERIFY_PREFIX = 'verify-email:';
const RESET_PREFIX = 'reset-password:';
/** Better Auth's email login codes (its emailOTP plugin): one row per address. */
const EMAIL_LOGIN_PREFIX = 'sign-in-otp-';

/** A user's passkey (docs/passwordless.md), as `GET /auth/passkeys` lists it. */
export interface Passkey {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/**
 * A passkey ceremony's start: the options for the browser (`navigator.credentials.create` or `.get`), and the flow,
 * sent back with the device's answer. The flow is Better Auth's signed challenge cookie, carried in the body so token
 * mode and an API on another site work too; the challenge itself stays in `ub_auth.verifications`, 5 minutes, once.
 */
export interface PasskeyCeremony {
  options: unknown;
  flow: string;
}

/** Longest passkey name, in characters. */
const PASSKEY_NAME_LENGTH = 64;
/** A flow as Better Auth signs it (URL-encoded): nothing that could add a cookie to the request. */
const FLOW = /^[A-Za-z0-9._~%-]{1,512}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Session {
  user: CurrentUser;
  /** Null after a signup when UB_AUTH_REQUIRE_VERIFIED_EMAIL is on: no session before the email is confirmed. */
  token: string | null;
}

const ROLES = (sql: Sql | TransactionSql, userId: string) =>
  sql<{ role: string }[]>`SELECT role FROM ub_auth.user_roles WHERE user_id = ${userId} ORDER BY role`;

/**
 * Email + password authentication on Better Auth (docs/better-auth.md): users, passwords, sessions and password reset
 * are Better Auth's, in `ub_auth`. This class keeps today's `/auth/*` behavior on top of it: the validation and error
 * codes, the verification link (single use, stored as its SHA-256), at most one email a minute, the emails sent from
 * SQL (`ub_auth.send_verification_email`, `ub_auth.send_password_reset_email`) with links to the frontend
 * (`UB_APP_URL`), and logout listeners for the realtime connections.
 */
export class AuthService {
  readonly #db: Db;
  readonly #auth: BetterAuth;
  readonly #requireVerifiedEmail: boolean;
  readonly #appUrl: string;
  readonly #emailLogin: boolean;
  readonly #logoutListeners: ((key: string) => void)[] = [];

  constructor(db: Db, config: UnobaseConfig) {
    this.#db = db;
    this.#requireVerifiedEmail = config.auth.requireVerifiedEmail;
    this.#appUrl = config.appUrl;
    this.#emailLogin = config.auth.emailLogin;
    this.#auth = createBetterAuth(db.sql, config, {
      sendResetPassword: async (user, token) => {
        const link = `${this.#appUrl}/reset-password?token=${encodeURIComponent(token)}`;
        await db.sql`SELECT ub_auth.send_password_reset_email(${user.id}, ${user.email}, ${link})`;
      },
      sendVerification: async (user) => {
        await db.asSystem((sql) => this.#sendVerification(sql, user.id, user.email));
      },
      sendEmailLogin: async (email, code) => {
        const query = new URLSearchParams({ email, code });
        const link = `${this.#appUrl}/email-login?${query}`;
        await db.sql`SELECT ub_auth.send_email_login_email(${email}, ${link}, ${code})`;
      },
    });
  }

  /**
   * `POST /auth/email-login` (docs/passwordless.md): a login code by email, with a link to the frontend's
   * `/email-login` page. Always succeeds, so the answer doesn't tell whether the address has an account; without
   * signups (`UB_AUTH_EMAIL_LOGIN_SIGNUP=false`) an unknown address gets nothing. At most one email a minute per
   * address. The new code replaces the previous one.
   */
  async emailLogin(email: unknown): Promise<void> {
    const normalized = normalizeEmail(email);
    await this.#db.asSystem(async (sql) => {
      // One request at a time per address: two at once can't both pass the check below.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${'email-login:' + normalized}))`;
      const [recent] = await sql`
        SELECT 1 FROM ub_auth.verifications
        WHERE identifier = ${EMAIL_LOGIN_PREFIX + normalized}
          AND created_at > now() - make_interval(secs => ${EMAIL_INTERVAL_SECONDS})`;
      if (recent) {
        return;
      }
      // Better Auth stores the code (hashed) and calls back with it: the email is sent from SQL (constructor).
      await this.#auth.api.sendVerificationOTP({ body: { email: normalized, type: 'sign-in' } });
    });
  }

  /**
   * `POST /auth/email-login/verify`: the code of the email (typed, or from its link). A session, as login; the
   * address is confirmed, and an unknown one gets its account (unless signups are off). An account that never confirmed
   * its address loses its other ways to log in and its sessions: whoever set them didn't prove they read the email.
   */
  async verifyEmailLogin(email: unknown, code: unknown): Promise<Session> {
    const normalized = normalizeEmail(email);
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
      throw invalidCode();
    }
    // The sessions Better Auth ends for an unconfirmed account: their realtime connections close too.
    const unproven = await this.#db.sql<{ token: string }[]>`
      SELECT s.token FROM ub_auth.sessions s JOIN ub_auth.users u ON u.id = s.user_id
      WHERE u.email = ${normalized} AND NOT u.email_verified`;
    let result;
    try {
      result = await this.#auth.api.signInEmailOTP({ body: { email: normalized, otp: code.trim() } });
    } catch (e) {
      if (e instanceof APIError && e.body?.code === 'OTP_EXPIRED') {
        throw ApiError.badRequest('code_expired', 'This code has expired: ask for a new one');
      }
      if (e instanceof APIError && e.body?.code === 'TOO_MANY_ATTEMPTS') {
        throw ApiError.badRequest('too_many_attempts', 'Too many wrong codes: ask for a new one');
      }
      if (e instanceof APIError && e.status === 'BAD_REQUEST') {
        throw invalidCode();
      }
      throw e;
    }
    this.#loggedOut(unproven.map((s) => s.token));
    return { user: await this.#currentUser(result.user), token: result.token };
  }

  /**
   * `POST /auth/passkeys/register/options` (docs/passwordless.md): adding a passkey to the logged-in user. Needs a
   * confirmed email address (an account someone else may have opened with this address can't get a passkey that would
   * outlive the owner taking it back) and a session less than a day old.
   */
  async passkeyRegisterOptions(user: CurrentUser, token: string): Promise<PasskeyCeremony> {
    if (!user.emailVerified) {
      throw new ApiError(403, 'email_not_verified', 'Confirm your email address before adding a passkey');
    }
    const { headers, response } = await passkeyCall(() =>
      this.#auth.api.generatePasskeyRegistrationOptions({
        headers: bearer(token),
        query: { name: user.email },
        returnHeaders: true,
      }),
    );
    return { options: response, flow: challengeFlow(headers) };
  }

  /** `POST /auth/passkeys/register`: the device's answer. Keeps the public key; an email tells the user. */
  async addPasskey(user: CurrentUser, token: string, input: Record<string, unknown>): Promise<Passkey> {
    const name = input.name === undefined || input.name === null ? undefined : passkeyName(input.name);
    const response = deviceResponse(input.response);
    const headers = await this.#flowHeaders(input.flow, bearer(token));
    const added = await passkeyCall(() =>
      this.#auth.api.verifyPasskeyRegistration({ body: { response, name }, headers }),
    );
    const [passkey] = await this.#passkeys(user.id, added.id);
    await this.#db.sql`SELECT ub_auth.send_passkey_added_email(${user.email}, ${this.#appUrl}, ${passkey!.name})`;
    return passkey!;
  }

  /** `POST /auth/passkeys/login/options`: logging in with a passkey; no email to type, the device offers its own. */
  async passkeyLoginOptions(): Promise<PasskeyCeremony> {
    const { headers, response } = await passkeyCall(() =>
      this.#auth.api.generatePasskeyAuthenticationOptions({ headers: new Headers(), returnHeaders: true }),
    );
    return { options: response, flow: challengeFlow(headers) };
  }

  /** `POST /auth/passkeys/login`: the device's signature. A session, as login. */
  async passkeyLogin(input: Record<string, unknown>): Promise<Session> {
    const response = deviceResponse(input.response);
    const headers = await this.#flowHeaders(input.flow, new Headers());
    const result = await passkeyCall(() =>
      this.#auth.api.verifyPasskeyAuthentication({ body: { response: response as never }, headers }),
    );
    await this.#db.sql`UPDATE ub_auth.passkeys SET last_used_at = now() WHERE credential_id = ${String(response.id)}`;
    return { user: await this.#currentUser(result.user), token: result.session.token };
  }

  /** `GET /auth/passkeys`: the user's passkeys, oldest first. */
  passkeys(user: CurrentUser): Promise<Passkey[]> {
    return this.#passkeys(user.id);
  }

  async renamePasskey(user: CurrentUser, id: string, name: unknown): Promise<Passkey> {
    const valid = passkeyName(name);
    const [row] = UUID.test(id)
      ? await this.#db.sql`
          UPDATE ub_auth.passkeys SET name = ${valid} WHERE id = ${id} AND user_id = ${user.id} RETURNING id`
      : [];
    if (!row) {
      throw passkeyNotFound();
    }
    return (await this.#passkeys(user.id, id))[0]!;
  }

  /** Removes a passkey; refused when it is the user's last way to log in (no password, provider or email login). */
  async removePasskey(user: CurrentUser, id: string): Promise<void> {
    if (!UUID.test(id)) {
      throw passkeyNotFound();
    }
    await this.#db.asSystem(async (sql) => {
      // One removal at a time per user: two at once can't both see another way left.
      await sql`SELECT 1 FROM ub_auth.users WHERE id = ${user.id} FOR UPDATE`;
      const [found] = await sql<{ others: number; accounts: number }[]>`
        SELECT (SELECT count(*)::int FROM ub_auth.passkeys WHERE user_id = ${user.id} AND id <> ${id}) AS others,
               (SELECT count(*)::int FROM ub_auth.accounts WHERE user_id = ${user.id}) AS accounts
        WHERE EXISTS (SELECT 1 FROM ub_auth.passkeys WHERE id = ${id} AND user_id = ${user.id})`;
      if (!found) {
        throw passkeyNotFound();
      }
      if (found.others === 0 && found.accounts === 0 && !this.#emailLogin) {
        throw new ApiError(409, 'last_login_method', 'This passkey is your only way to log in: add another one first');
      }
      await sql`DELETE FROM ub_auth.passkeys WHERE id = ${id}`;
    });
  }

  async #passkeys(userId: string, id?: string): Promise<Passkey[]> {
    const sql = this.#db.sql;
    return sql<Passkey[]>`
      SELECT id, coalesce(name, 'Passkey') AS name, created_at AS "createdAt", last_used_at AS "lastUsedAt"
      FROM ub_auth.passkeys
      WHERE user_id = ${userId} ${id === undefined ? sql`` : sql`AND id = ${id}`}
      ORDER BY created_at, id`;
  }

  /** The request headers for a ceremony's second step: the flow back as Better Auth's challenge cookie. */
  async #flowHeaders(flow: unknown, headers: Headers): Promise<Headers> {
    if (typeof flow !== 'string' || !FLOW.test(flow)) {
      throw invalidFlow();
    }
    const cookie = (await this.#auth.$context).createAuthCookie(PASSKEY_CHALLENGE);
    headers.set('cookie', `${cookie.name}=${flow}`);
    return headers;
  }

  /**
   * Token mode's one-time code (docs/social-login.md): for the session a provider login just opened (its token, from
   * the session cookie), a code valid one minute, exchanged by the client at `POST /auth/one-time-token/verify`.
   * Null without a valid session.
   */
  async oneTimeCode(token: string | null): Promise<string | null> {
    if (!token || token.trim() === '' || !(await this.#session(token))) {
      return null;
    }
    const { token: code } = await this.#auth.api.generateOneTimeToken({ headers: bearer(token) });
    return code;
  }

  /** The Better Auth instance, for what today's endpoints don't cover. */
  get betterAuth(): BetterAuth {
    return this.#auth;
  }

  /** Creates the account and sends the verification email; then a session, unless one must wait. */
  async signup(email: unknown, password: unknown): Promise<Session> {
    const normalized = normalizeEmail(email);
    const valid = validatePassword(password);
    let result;
    try {
      result = await this.#auth.api.signUpEmail({ body: { email: normalized, password: valid, name: '' } });
    } catch (e) {
      if (e instanceof APIError && String(e.body?.code).startsWith('USER_ALREADY_EXISTS')) {
        throw new ApiError(409, 'email_taken', 'An account with this email already exists');
      }
      throw e;
    }
    const user: CurrentUser = { id: result.user.id, email: result.user.email, emailVerified: false, roles: [] };
    await this.#db.asSystem((sql) => this.#sendVerification(sql, user.id, user.email));
    return { user, token: this.#requireVerifiedEmail ? null : result.token };
  }

  async login(email: unknown, password: unknown): Promise<Session> {
    const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const candidate = typeof password === 'string' ? password : '';
    let result;
    try {
      result = await this.#auth.api.signInEmail({ body: { email: normalized, password: candidate } });
    } catch (e) {
      if (e instanceof APIError && e.body?.code === 'EMAIL_NOT_VERIFIED') {
        throw new ApiError(403, 'email_not_verified', 'Confirm your email address first: open the link we sent you');
      }
      if (e instanceof APIError && (e.status === 'UNAUTHORIZED' || e.status === 'BAD_REQUEST')) {
        throw new ApiError(401, 'invalid_credentials', 'Invalid email or password');
      }
      throw e;
    }
    return { user: await this.#currentUser(result.user), token: result.token };
  }

  /** The user of a valid, unexpired session token (or session cookie value), or null. */
  async findSession(token: string | null): Promise<CurrentUser | null> {
    if (!token || token.trim() === '') {
      return null;
    }
    const found = await this.#session(token);
    return found ? this.#currentUser(found.user) : null;
  }

  async logout(token: string | null): Promise<void> {
    if (!token || token.trim() === '') {
      return;
    }
    const found = await this.#session(token);
    if (!found) {
      return;
    }
    await this.#auth.api.revokeSession({ body: { token: found.session.token }, headers: bearer(token) });
    this.#loggedOut([found.session.token]);
  }

  /** `POST /auth/verify-email`: the link of the verification email. Works once; the user needn't be logged in. */
  async verifyEmail(token: unknown): Promise<CurrentUser> {
    if (typeof token !== 'string' || token.trim() === '') {
      throw invalidLink();
    }
    return this.#db.asSystem(async (sql) => {
      const [link] = await sql<{ value: string; valid: boolean }[]>`
        DELETE FROM ub_auth.verifications WHERE identifier = ${VERIFY_PREFIX + hashToken(token)}
        RETURNING value, expires_at > now() AS valid`;
      if (!link?.valid) {
        throw invalidLink();
      }
      const { userId, email } = JSON.parse(link.value) as { userId: string; email: string };
      const [row] = await sql<{ id: string; email: string }[]>`
        UPDATE ub_auth.users SET email_verified = true, updated_at = now()
        WHERE id = ${userId} AND email = ${email}
        RETURNING id, email`;
      if (!row) {
        throw invalidLink(); // the address changed since the link was sent
      }
      return {
        id: row.id,
        email: row.email,
        emailVerified: true,
        roles: (await ROLES(sql, row.id)).map((r) => r.role),
      };
    });
  }

  /** `POST /auth/resend-verification`: another verification email for the logged-in user. */
  async resendVerification(user: CurrentUser): Promise<void> {
    await this.#db.asSystem(async (sql) => {
      const [row] = await sql<
        { id: string; email: string; email_verified: boolean }[]
      >`SELECT id, email, email_verified FROM ub_auth.users WHERE id = ${user.id}`;
      if (!row) {
        throw ApiError.unauthorized();
      }
      if (row.email_verified) {
        throw new ApiError(409, 'already_verified', 'Your email address is already confirmed');
      }
      if (!(await this.#sendVerification(sql, row.id, row.email))) {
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
    const send = await this.#db.asSystem(async (sql) => {
      const [row] = await sql<{ id: string }[]>`SELECT id FROM ub_auth.users WHERE email = ${normalized} FOR UPDATE`;
      if (!row) {
        return false;
      }
      await sql`DELETE FROM ub_auth.verifications WHERE value = ${row.id} AND identifier LIKE 'reset-password:%' AND expires_at <= now()`;
      const [recent] = await sql`
        SELECT 1 FROM ub_auth.verifications
        WHERE value = ${row.id} AND identifier LIKE 'reset-password:%'
          AND created_at > now() - make_interval(secs => ${EMAIL_INTERVAL_SECONDS})`;
      return !recent;
    });
    if (send) {
      // Better Auth stores the token and calls back with it: the email is sent from SQL (constructor).
      await this.#auth.api.requestPasswordReset({ body: { email: normalized } });
    }
  }

  /**
   * `POST /auth/reset-password`: the link of the reset email, with the new password. Works once. Logs out every session
   * of the account, and confirms the address (the link proved the user reads it).
   */
  async resetPassword(token: unknown, password: unknown): Promise<void> {
    const valid = validatePassword(password);
    if (typeof token !== 'string' || token.trim() === '') {
      throw invalidLink();
    }
    const [link] = await this.#db.sql<{ user_id: string; valid: boolean }[]>`
      SELECT value AS user_id, expires_at > now() AS valid FROM ub_auth.verifications
      WHERE identifier = ${RESET_PREFIX + token}`;
    if (!link?.valid) {
      throw invalidLink();
    }
    const sessions = await this.#db.sql<{ token: string }[]>`
      SELECT token FROM ub_auth.sessions WHERE user_id = ${link.user_id}`;
    try {
      await this.#auth.api.resetPassword({ body: { token, newPassword: valid } });
    } catch (e) {
      if (e instanceof APIError && e.status === 'BAD_REQUEST') {
        throw invalidLink();
      }
      throw e;
    }
    await this.#db.sql`
      UPDATE ub_auth.users SET email_verified = true, updated_at = now() WHERE id = ${link.user_id}`;
    await this.#db.sql`
      DELETE FROM ub_auth.verifications WHERE value = ${link.user_id} AND identifier LIKE 'reset-password:%'`;
    this.#loggedOut(sessions.map((s) => s.token));
  }

  /** Called after a logout with the session's key ({@link sessionKey}): the realtime connections of that session close. */
  onLogout(listener: (key: string) => void): void {
    this.#logoutListeners.push(listener);
  }

  /** Better Auth's session for a token (raw, or a signed cookie value), or null. */
  async #session(token: string) {
    try {
      return await this.#auth.api.getSession({ headers: bearer(token) });
    } catch {
      return null;
    }
  }

  async #currentUser(user: { id: string; email: string; emailVerified: boolean }): Promise<CurrentUser> {
    const roles = await ROLES(this.#db.sql, user.id);
    return { id: user.id, email: user.email, emailVerified: user.emailVerified, roles: roles.map((r) => r.role) };
  }

  /**
   * Creates a verification link and sends its email (SQL: ub_auth.send_verification_email), in the caller's
   * transaction. False, sending nothing, when one was sent less than a minute ago.
   */
  async #sendVerification(sql: TransactionSql, userId: string, email: string): Promise<boolean> {
    // One link request at a time per user: two at once can't both pass the check below.
    await sql`SELECT 1 FROM ub_auth.users WHERE id = ${userId} FOR UPDATE`;
    await sql`
      DELETE FROM ub_auth.verifications
      WHERE identifier LIKE 'verify-email:%' AND value::jsonb ->> 'userId' = ${userId} AND expires_at <= now()`;
    const [recent] = await sql`
      SELECT 1 FROM ub_auth.verifications
      WHERE identifier LIKE 'verify-email:%' AND value::jsonb ->> 'userId' = ${userId}
        AND created_at > now() - make_interval(secs => ${EMAIL_INTERVAL_SECONDS})`;
    if (recent) {
      return false;
    }
    const token = newToken();
    await sql`
      INSERT INTO ub_auth.verifications (identifier, value, expires_at)
      VALUES (${VERIFY_PREFIX + hashToken(token)}, ${JSON.stringify({ userId, email })},
              now() + make_interval(hours => ${VERIFY_EMAIL_HOURS}))`;
    const link = `${this.#appUrl}/verify-email?token=${token}`;
    await sql`SELECT ub_auth.send_verification_email(${userId}, ${email}, ${link})`;
    return true;
  }

  #loggedOut(tokens: string[]): void {
    for (const token of tokens) {
      for (const listener of this.#logoutListeners) {
        listener(sessionKey(token));
      }
    }
  }
}

function bearer(token: string): Headers {
  return new Headers({ authorization: `Bearer ${token}` });
}

/** Better Auth's passkey errors, as ours. */
async function passkeyCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (!(e instanceof APIError)) throw e;
    switch (e.body?.code) {
      case 'SESSION_NOT_FRESH':
        throw new ApiError(403, 'session_not_fresh', 'Log in again to add a passkey');
      case 'CHALLENGE_NOT_FOUND':
        throw invalidFlow();
      case 'PASSKEY_NOT_FOUND':
      case 'AUTHENTICATION_FAILED':
        throw new ApiError(401, 'invalid_passkey', 'This passkey cannot log in here');
      case 'FAILED_TO_VERIFY_REGISTRATION':
      case 'YOU_ARE_NOT_ALLOWED_TO_REGISTER_THIS_PASSKEY':
        throw ApiError.badRequest('invalid_passkey', 'The device did not make a valid passkey');
      case 'UNAUTHORIZED':
        throw ApiError.unauthorized();
    }
    throw e;
  }
}

/** The flow of a ceremony's start: the value of the challenge cookie Better Auth set. */
function challengeFlow(headers: Headers): string {
  for (const cookie of headers.getSetCookie()) {
    const pair = cookie.split(';')[0]!;
    const at = pair.indexOf('=');
    if (pair.slice(0, at).endsWith(PASSKEY_CHALLENGE)) {
      return pair.slice(at + 1);
    }
  }
  throw new Error('Better Auth set no passkey challenge cookie');
}

/** The device's answer, as the browser's toJSON() gives it: an object with the credential's id. */
function deviceResponse(response: unknown): Record<string, unknown> {
  if (typeof response !== 'object' || response === null || typeof (response as { id?: unknown }).id !== 'string') {
    throw ApiError.badRequest('invalid_body', 'response must be the credential from the browser (its toJSON())');
  }
  return response as Record<string, unknown>;
}

function passkeyName(name: unknown): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed === '' || trimmed.length > PASSKEY_NAME_LENGTH) {
    throw ApiError.badRequest('invalid_name', `The name must have 1 to ${PASSKEY_NAME_LENGTH} characters`);
  }
  return trimmed;
}

function invalidFlow(): ApiError {
  return ApiError.badRequest('invalid_flow', 'This passkey request has expired or was used: start again');
}

function passkeyNotFound(): ApiError {
  return new ApiError(404, 'not_found', 'No such passkey');
}

function invalidCode(): ApiError {
  return ApiError.badRequest('invalid_code', 'This code is wrong or has expired');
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
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw ApiError.badRequest('password_too_long', `The password must have at most ${MAX_PASSWORD_LENGTH} characters`);
  }
  return password;
}
