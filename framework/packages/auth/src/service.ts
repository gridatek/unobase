import { createHmac, randomUUID } from 'node:crypto';

import {
  ApiError,
  type CurrentUser,
  type Db,
  type Sql,
  type TransactionSql,
  type UnobaseConfig,
} from '@unobase/core';
import {
  camelKeys,
  createDriverPool,
  type DriverSql,
  type FoundSession,
  hashToken,
  newToken,
  sessionKey,
  type Sessions,
} from '@unobase/core/internal';
import { APIError } from 'better-auth/api';

import {
  type BetterAuth,
  PASSKEY_CHALLENGE,
  TWO_FACTOR_TICKET,
  TWO_FACTOR_TICKET_SECONDS,
  createBetterAuth,
} from './better-auth.ts';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MIN_PASSWORD_LENGTH = 8;
/** The longest password accepted, in characters (Better Auth's limit). */
export const MAX_PASSWORD_LENGTH = 128;

/** How long the verification link works, in hours (docs/auth/authentication.md). The reset link: 1 hour. */
const VERIFY_EMAIL_HOURS = 24;
/** At most one email of each kind per user in this time (seconds): no flooding someone's inbox. */
const EMAIL_INTERVAL_SECONDS = 60;
/** The backend's own limits per address count a minute (auth.rate-limit.login, auth.rate-limit.signup). */
const RATE_WINDOW_MS = 60_000;
/** Our keys in \`ub_auth.rate_limits\`, apart from Better Auth's (\`address|path\` both). */
const RATE_KEY_PREFIX = 'unobase:';

const VERIFY_PREFIX = 'verify-email:';
const RESET_PREFIX = 'reset-password:';
/** Better Auth's email login codes (its emailOTP plugin): one row per address. */
const EMAIL_LOGIN_PREFIX = 'sign-in-otp-';

/** A user's passkey (docs/auth/passwordless.md), as `GET /auth/passkeys` lists it. */
export interface Passkey {
  id: string;
  name: string;
  createdAt: Temporal.Instant;
  lastUsedAt: Temporal.Instant | null;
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
  /** Null after a signup when auth.require-verified-email is on: no session before the email is confirmed. */
  token: string | null;
}

/**
 * A login waiting for its second step (docs/auth/two-factor.md): no session yet. The ticket goes to
 * `POST /auth/two-factor/verify` with a code; it is single use, 5 minutes, 5 wrong codes.
 */
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  ticket: string;
}

/** What a first step gives: a session, or a ticket for the second step. */
export type LoginResult = Session | TwoFactorChallenge;

/** An accepted authenticator code is refused again for this long (seconds): it covers the clock drift allowed. */
const USED_CODE_SECONDS = 120;
/** Wrong codes on a logged-in session before its second step locks, and for how long (as Better Auth's login lock). */
const TWO_FACTOR_MAX_FAILURES = 10;
const TWO_FACTOR_LOCK_SECONDS = 15 * 60;
/** A session older than this can't set up two-factor or add a passkey: log in again (Better Auth's fresh age). */
const FRESH_SESSION_SECONDS = 24 * 60 * 60;

const ROLES = (sql: Sql | TransactionSql, userId: string) =>
  sql<
    { role: string }[]
  >`SELECT role FROM ub_auth.user_roles WHERE user_id = ${userId} AND app IS NULL ORDER BY role`;

/**
 * Email + password authentication on Better Auth (docs/auth/better-auth.md): users, passwords, sessions and password reset
 * are Better Auth's, in `ub_auth`. This class keeps today's `/auth/*` behavior on top of it: the validation and error
 * codes, the verification link (single use, stored as its SHA-256), at most one email a minute, the emails sent from
 * SQL (`ub_auth.send_verification_email`, `ub_auth.send_password_reset_email`) with links to the frontend
 * (`frontend.url`), and logout listeners for the realtime connections.
 */
export class AuthService implements Sessions {
  readonly #db: Db;
  /** Better Auth's own pool: postgres.js' own types (Date), which it expects; the project's values are Temporal. */
  readonly #driver: DriverSql;
  readonly #auth: BetterAuth;
  readonly #requireVerifiedEmail: boolean;
  readonly #appUrl: string;
  /** The login server's issuer, as in its tokens and discovery document: the backend's URL + /auth. */
  readonly #issuer: string;
  readonly #emailLogin: boolean;
  readonly #twoFactor: boolean;
  readonly #logoutListeners: ((key: string) => void)[] = [];

  constructor(db: Db, config: UnobaseConfig) {
    this.#db = db;
    this.#requireVerifiedEmail = config.auth.requireVerifiedEmail;
    this.#appUrl = config.appUrl;
    this.#issuer = `${config.backendUrl}/auth`;
    this.#emailLogin = config.auth.emailLogin;
    this.#twoFactor = config.auth.twoFactor !== null;
    this.#driver = createDriverPool(config.db);
    this.#auth = createBetterAuth(this.#driver, config, {
      sendResetPassword: async (user, token) => {
        const link = `${this.#appUrl}/reset-password?token=${encodeURIComponent(token)}`;
        await db.sql`SELECT ub_auth.send_password_reset_email(${user.id}, ${user.email}, ${link})`;
      },
      sendVerification: async (user) => {
        await db.asSystem((sql) =>
          this.#sendVerification(sql, user.id, user.email),
        );
      },
      rolesOf: async (userId, app) => {
        const rows = await db.sql<{ role: string }[]>`
          SELECT role FROM ub_auth.user_roles WHERE user_id = ${userId} AND app = ${app} ORDER BY role`;
        return rows.map((row) => row.role);
      },
      sendEmailLogin: async (email, code) => {
        const query = new URLSearchParams({ email, code });
        const link = `${this.#appUrl}/email-login?${query}`;
        await db.sql`SELECT ub_auth.send_email_login_email(${email}, ${link}, ${code})`;
      },
    });
  }

  /** Closes Better Auth's pool (the piece's stop). */
  async close(): Promise<void> {
    await this.#driver.end();
  }

  /**
   * `POST /auth/email-login` (docs/auth/passwordless.md): a login code by email, with a link to the frontend's
   * `/email-login` page. Always succeeds, so the answer doesn't tell whether the address has an account; without
   * signups (`auth.email-login.signup=false`) an unknown address gets nothing. At most one email a minute per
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
      await this.#auth.api.sendVerificationOTP({
        body: { email: normalized, type: 'sign-in' },
      });
    });
  }

  /**
   * `POST /auth/email-login/verify`: the code of the email (typed, or from its link). A session, as login; the
   * address is confirmed, and an unknown one gets its account (unless signups are off). An account that never confirmed
   * its address loses its other ways to log in and its sessions: whoever set them didn't prove they read the email.
   */
  async verifyEmailLogin(email: unknown, code: unknown): Promise<LoginResult> {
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
      result = await this.#auth.api.signInEmailOTP({
        body: { email: normalized, otp: code.trim() },
      });
    } catch (e) {
      if (e instanceof APIError && e.body?.code === 'OTP_EXPIRED') {
        throw ApiError.badRequest(
          'code_expired',
          'This code has expired: ask for a new one',
        );
      }
      if (e instanceof APIError && e.body?.code === 'TOO_MANY_ATTEMPTS') {
        throw ApiError.badRequest(
          'too_many_attempts',
          'Too many wrong codes: ask for a new one',
        );
      }
      if (e instanceof APIError && e.status === 'BAD_REQUEST') {
        throw invalidCode();
      }
      throw e;
    }
    this.#loggedOut(unproven.map((s) => s.token));
    // The email alone is one factor: with two-factor on, the session waits for a code (Better Auth only does this for
    // the password login).
    const [user] = await this.#db.sql<{ two_factor_enabled: boolean }[]>`
      SELECT two_factor_enabled FROM ub_auth.users WHERE id = ${result.user.id}`;
    if (this.#twoFactor && user?.two_factor_enabled) {
      await this.#db
        .sql`DELETE FROM ub_auth.sessions WHERE token = ${result.token}`;
      return {
        twoFactorRequired: true,
        ticket: await this.#newTicket(result.user.id),
      };
    }
    return { user: await this.#currentUser(result.user), token: result.token };
  }

  /**
   * `POST /auth/two-factor/setup` (docs/auth/two-factor.md): a new authenticator secret for the logged-in user, as an
   * `otpauth://` URL for a QR code and as text. Nothing is on until `enable` gets a code from it. Needs the password
   * when the account has one, else a login less than a day old.
   */
  async twoFactorSetup(
    user: CurrentUser,
    token: string,
    password: unknown,
  ): Promise<{ otpauthUrl: string; secret: string }> {
    if (user.twoFactor) {
      throw new ApiError(
        409,
        'already_enabled',
        'Two-factor authentication is already on',
      );
    }
    const body = await this.#passwordIfAny(
      user,
      token,
      password,
      'set up two-factor authentication',
    );
    const result = (await twoFactorCall(() =>
      this.#auth.api.enableTwoFactor({ body, headers: bearer(token) }),
    )) as {
      totpURI?: string;
    };
    const otpauthUrl = result.totpURI!;
    return {
      otpauthUrl,
      secret: new URL(otpauthUrl).searchParams.get('secret')!,
    };
  }

  /**
   * `POST /auth/two-factor/enable { code }`: a code from the new secret turns two-factor on. The 10 recovery codes,
   * shown once; the session counts as having passed a second step; an email tells the user.
   */
  async twoFactorEnable(
    user: CurrentUser,
    token: string,
    code: unknown,
  ): Promise<{ recoveryCodes: string[] }> {
    const [pending] = await this.#db.sql`
      SELECT 1 FROM ub_auth.two_factors WHERE user_id = ${user.id} AND NOT verified`;
    if (!pending) {
      throw user.twoFactor
        ? new ApiError(
            409,
            'already_enabled',
            'Two-factor authentication is already on',
          )
        : new ApiError(
            409,
            'setup_required',
            'Set up two-factor authentication first',
          );
    }
    await this.#secondStep({ code }, user.id, token);
    const { backupCodes } = await this.#auth.api.viewBackupCodes({
      body: { userId: user.id },
    });
    await this.#db
      .sql`SELECT ub_auth.send_two_factor_enabled_email(${user.email}, ${this.#appUrl})`;
    return { recoveryCodes: backupCodes };
  }

  /**
   * `POST /auth/two-factor/verify`: the second step. With a ticket (a login waiting for it): the session. Without one,
   * on a logged-in session (a social login of a user whose role requires two-factor): the same session, now counted as
   * having passed it. A current code, or a recovery code (used up; an email says how many are left).
   */
  async twoFactorVerify(
    input: Record<string, unknown>,
    current: { user: CurrentUser; token: string } | null,
  ) {
    if (typeof input.ticket === 'string') {
      const [ticket] = await this.#db.sql<{ user_id: string }[]>`
        SELECT value AS user_id FROM ub_auth.verifications
        WHERE identifier = ${ticketIdentifier(input.ticket)} AND expires_at > now()`;
      if (!ticket) {
        throw invalidTicket();
      }
      const result = await this.#secondStep(
        input,
        ticket.user_id,
        null,
        input.ticket,
      );
      return {
        user: await this.#currentUser(result.user),
        token: result.token,
      };
    }
    if (!current) {
      throw ApiError.unauthorized();
    }
    if (!current.user.twoFactor) {
      throw new ApiError(
        409,
        'not_enabled',
        'Two-factor authentication is not on: set it up first',
      );
    }
    await this.#secondStep(input, current.user.id, current.token);
    return { user: current.user, token: current.token };
  }

  /**
   * `POST /auth/two-factor/disable`: with a current code or a recovery code, and the password when the account has
   * one. An email tells the user.
   */
  async twoFactorDisable(
    user: CurrentUser,
    token: string,
    input: Record<string, unknown>,
  ): Promise<void> {
    if (!user.twoFactor) {
      throw new ApiError(
        409,
        'not_enabled',
        'Two-factor authentication is not on',
      );
    }
    const body = await this.#passwordIfAny(
      user,
      token,
      input.password,
      'turn two-factor authentication off',
    );
    await this.#secondStep(input, user.id, token, undefined, { quiet: true });
    await this.#keepToken(token, () =>
      twoFactorCall(() =>
        this.#auth.api.disableTwoFactor({
          body,
          headers: bearer(token),
          returnHeaders: true,
        }),
      ),
    );
    await this.#db
      .sql`SELECT ub_auth.send_two_factor_disabled_email(${user.email}, ${this.#appUrl})`;
  }

  /**
   * `POST /auth/two-factor/recovery-codes { code, password? }`: 10 new recovery codes; the old ones stop working. The
   * password when the account has one.
   */
  async newRecoveryCodes(
    user: CurrentUser,
    token: string,
    input: Record<string, unknown>,
  ): Promise<{ recoveryCodes: string[] }> {
    if (!user.twoFactor) {
      throw new ApiError(
        409,
        'not_enabled',
        'Two-factor authentication is not on',
      );
    }
    const body = await this.#passwordIfAny(
      user,
      token,
      input.password,
      'make new recovery codes',
    );
    await this.#secondStep({ code: input.code }, user.id, token);
    const { backupCodes } = await twoFactorCall(() =>
      this.#auth.api.generateBackupCodes({ body, headers: bearer(token) }),
    );
    return { recoveryCodes: backupCodes };
  }

  /**
   * Checks a second step: a current code (once: an accepted code is refused again for 2 minutes) or a recovery code.
   * With a ticket, Better Auth counts the wrong codes (5 a ticket, 10 in a row lock the account's logins for 15
   * minutes) and opens the session; on a logged-in session (`token`), the same budget is counted here, and the
   * session is marked as having passed it. Turning two-factor on is the first code accepted on a set-up secret.
   */
  async #secondStep(
    input: Record<string, unknown>,
    userId: string,
    token: string | null,
    ticket?: string,
    { quiet = false }: { quiet?: boolean } = {},
  ): Promise<{
    token: string;
    user: { id: string; email: string; emailVerified: boolean };
  }> {
    const code = typeof input.code === 'string' ? input.code.trim() : undefined;
    const recoveryCode =
      typeof input.recoveryCode === 'string'
        ? input.recoveryCode.trim()
        : undefined;
    if ((code === undefined) === (recoveryCode === undefined)) {
      throw ApiError.badRequest(
        'invalid_body',
        'The request body must have code or recoveryCode',
      );
    }
    if (code !== undefined && !/^\d{6}$/.test(code)) {
      throw invalidCode();
    }
    const headers = token ? bearer(token) : await this.#ticketHeaders(ticket!);
    const usedCode = `totp-used:${userId}:${code}`;
    const result = await this.#db.asSystem(async (sql) => {
      // One second step at a time per user: the same code can't pass twice at once.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${'two-factor:' + userId}))`;
      if (token) {
        const [locked] = await sql`
          SELECT 1 FROM ub_auth.two_factors WHERE user_id = ${userId} AND locked_until > now()`;
        if (locked) {
          throw tooManyCodes();
        }
      }
      if (code !== undefined) {
        const [used] = await sql`
          SELECT 1 FROM ub_auth.verifications WHERE identifier = ${usedCode} AND expires_at > now()`;
        if (used) {
          throw invalidCode();
        }
      }
      let verified: {
        token: string;
        user: { id: string; email: string; emailVerified: boolean };
      };
      try {
        verified = (await twoFactorCall(() =>
          code !== undefined
            ? this.#keepToken(token, () =>
                this.#auth.api.verifyTOTP({
                  body: { code },
                  headers,
                  returnHeaders: true,
                }),
              )
            : this.#auth.api.verifyBackupCode({
                body: { code: recoveryCode! },
                headers,
              }),
        )) as typeof verified;
      } catch (e) {
        if (token && e instanceof ApiError && e.code === 'invalid_code') {
          // Outside this transaction, which the error rolls back.
          await this.#db.sql`
            UPDATE ub_auth.two_factors
            SET failed_verification_count = failed_verification_count + 1,
                locked_until = CASE WHEN failed_verification_count + 1 >= ${TWO_FACTOR_MAX_FAILURES}
                                    THEN now() + make_interval(secs => ${TWO_FACTOR_LOCK_SECONDS}) END
            WHERE user_id = ${userId}`;
        }
        throw e;
      }
      if (code !== undefined) {
        await sql`
          INSERT INTO ub_auth.verifications (identifier, value, expires_at)
          VALUES (${usedCode}, ${userId}, now() + make_interval(secs => ${USED_CODE_SECONDS}))`;
      }
      if (token) {
        await sql`
          UPDATE ub_auth.two_factors SET failed_verification_count = 0, locked_until = NULL WHERE user_id = ${userId}`;
      }
      await sql`UPDATE ub_auth.sessions SET two_factor = true WHERE token = ${verified.token}`;
      return verified;
    });
    if (recoveryCode !== undefined && !quiet) {
      const { backupCodes } = await this.#auth.api.viewBackupCodes({
        body: { userId },
      });
      await this.#db.sql`
        SELECT ub_auth.send_recovery_code_used_email(${result.user.email}, ${this.#appUrl}, ${backupCodes.length})`;
    }
    return result;
  }

  /**
   * Runs a Better Auth call that replaces the session (it does when two-factor is turned on or off), then gives the new
   * session the old token back: clients and their realtime connections keep theirs. The call's answer, with the token.
   */
  async #keepToken<T>(
    token: string | null,
    call: () => Promise<{ headers: Headers; response: T }>,
  ): Promise<T & { token: string }> {
    const { headers, response } = await call();
    const body = response as T & { token?: string };
    if (!token) {
      return body as T & { token: string };
    }
    const cookie = (await this.#auth.$context).authCookies.sessionToken.name;
    for (const set of headers.getSetCookie()) {
      const pair = set.split(';')[0]!;
      const at = pair.indexOf('=');
      const value = decodeURIComponent(pair.slice(at + 1));
      if (pair.slice(0, at) === cookie && value !== '') {
        const replaced = value.slice(0, value.lastIndexOf('.'));
        if (replaced !== token) {
          await this.#db
            .sql`UPDATE ub_auth.sessions SET token = ${token} WHERE token = ${replaced}`;
        }
      }
    }
    return { ...body, token };
  }

  /** A ticket for a login's second step, as Better Auth makes them after a password (its signed cookie's value). */
  async #newTicket(userId: string): Promise<string> {
    const identifier = `2fa-${newToken()}`;
    await this.#db.sql`
      INSERT INTO ub_auth.verifications (identifier, value, expires_at)
      VALUES (${identifier}, ${userId}, now() + make_interval(secs => ${TWO_FACTOR_TICKET_SECONDS})),
             (${'2fa-attempts-' + identifier}, '0', now() + make_interval(secs => ${TWO_FACTOR_TICKET_SECONDS}))`;
    const secret = (await this.#auth.$context).secret;
    const signature = createHmac('sha256', secret)
      .update(identifier)
      .digest('base64');
    return encodeURIComponent(`${identifier}.${signature}`);
  }

  /** The request headers for a ticket: Better Auth's two-factor cookie. */
  async #ticketHeaders(ticket: string): Promise<Headers> {
    if (!FLOW.test(ticket)) {
      throw invalidTicket();
    }
    const cookie = (await this.#auth.$context).createAuthCookie(
      TWO_FACTOR_TICKET,
    );
    return new Headers({ cookie: `${cookie.name}=${ticket}` });
  }

  /**
   * Changing two-factor needs the password when the account has one (Better Auth checks it), else a login less than a
   * day old (users of email login, passkeys or a provider have no password). The body for Better Auth.
   */
  async #passwordIfAny(
    user: CurrentUser,
    token: string,
    password: unknown,
    what: string,
  ): Promise<{ password?: string }> {
    const [account] = await this.#db.sql`
      SELECT 1 FROM ub_auth.accounts
      WHERE user_id = ${user.id} AND provider_id = 'credential' AND password IS NOT NULL`;
    if (!account) {
      await this.#requireFreshSession(token, `Log in again to ${what}`);
      return {};
    }
    if (typeof password !== 'string' || password === '') {
      throw ApiError.badRequest(
        'password_required',
        `Your password is needed to ${what}`,
      );
    }
    return { password };
  }

  async #requireFreshSession(token: string, message: string): Promise<void> {
    const [fresh] = await this.#db.sql`
      SELECT 1 FROM ub_auth.sessions
      WHERE token = ${token} AND created_at > now() - make_interval(secs => ${FRESH_SESSION_SECONDS})`;
    if (!fresh) {
      throw new ApiError(403, 'session_not_fresh', message);
    }
  }

  /**
   * `POST /auth/passkeys/register/options` (docs/auth/passwordless.md): adding a passkey to the logged-in user. Needs a
   * confirmed email address (an account someone else may have opened with this address can't get a passkey that would
   * outlive the owner taking it back) and a session less than a day old.
   */
  async passkeyRegisterOptions(
    user: CurrentUser,
    token: string,
  ): Promise<PasskeyCeremony> {
    if (!user.emailVerified) {
      throw new ApiError(
        403,
        'email_not_verified',
        'Confirm your email address before adding a passkey',
      );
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
  async addPasskey(
    user: CurrentUser,
    token: string,
    input: Record<string, unknown>,
  ): Promise<Passkey> {
    const name =
      input.name === undefined || input.name === null
        ? undefined
        : passkeyName(input.name);
    const response = deviceResponse(input.response);
    const headers = await this.#flowHeaders(input.flow, bearer(token));
    const added = await passkeyCall(() =>
      this.#auth.api.verifyPasskeyRegistration({
        body: { response, name },
        headers,
      }),
    );
    const [passkey] = await this.#passkeys(user.id, added.id);
    await this.#db
      .sql`SELECT ub_auth.send_passkey_added_email(${user.email}, ${this.#appUrl}, ${passkey!.name})`;
    return passkey!;
  }

  /** `POST /auth/passkeys/login/options`: logging in with a passkey; no email to type, the device offers its own. */
  async passkeyLoginOptions(): Promise<PasskeyCeremony> {
    const { headers, response } = await passkeyCall(() =>
      this.#auth.api.generatePasskeyAuthenticationOptions({
        headers: new Headers(),
        returnHeaders: true,
      }),
    );
    return { options: response, flow: challengeFlow(headers) };
  }

  /** `POST /auth/passkeys/login`: the device's signature. A session, as login. */
  async passkeyLogin(input: Record<string, unknown>): Promise<Session> {
    const response = deviceResponse(input.response);
    const headers = await this.#flowHeaders(input.flow, new Headers());
    const result = await passkeyCall(() =>
      this.#auth.api.verifyPasskeyAuthentication({
        body: { response: response as never },
        headers,
      }),
    );
    await this.#db
      .sql`UPDATE ub_auth.passkeys SET last_used_at = now() WHERE credential_id = ${String(response.id)}`;
    // A device and a fingerprint or PIN: two factors (docs/auth/two-factor.md).
    await this.#db
      .sql`UPDATE ub_auth.sessions SET two_factor = true WHERE token = ${result.session.token}`;
    return {
      user: await this.#currentUser(result.user),
      token: result.session.token,
    };
  }

  /** `GET /auth/passkeys`: the user's passkeys, oldest first. */
  passkeys(user: CurrentUser): Promise<Passkey[]> {
    return this.#passkeys(user.id);
  }

  async renamePasskey(
    user: CurrentUser,
    id: string,
    name: unknown,
  ): Promise<Passkey> {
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
        throw new ApiError(
          409,
          'last_login_method',
          'This passkey is your only way to log in: add another one first',
        );
      }
      await sql`DELETE FROM ub_auth.passkeys WHERE id = ${id}`;
    });
  }

  async #passkeys(userId: string, id?: string): Promise<Passkey[]> {
    const sql = this.#db.sql;
    return camelKeys<Passkey>(
      await sql`
        SELECT id, coalesce(name, 'Passkey') AS name, created_at, last_used_at
        FROM ub_auth.passkeys
        WHERE user_id = ${userId} ${id === undefined ? sql`` : sql`AND id = ${id}`}
        ORDER BY created_at, id`,
    );
  }

  /** The request headers for a ceremony's second step: the flow back as Better Auth's challenge cookie. */
  async #flowHeaders(flow: unknown, headers: Headers): Promise<Headers> {
    if (typeof flow !== 'string' || !FLOW.test(flow)) {
      throw invalidFlow();
    }
    const cookie = (await this.#auth.$context).createAuthCookie(
      PASSKEY_CHALLENGE,
    );
    headers.set('cookie', `${cookie.name}=${flow}`);
    return headers;
  }

  /**
   * Token mode's one-time code (docs/auth/social-login.md): for the session a provider login just opened (its token, from
   * the session cookie), a code valid one minute, exchanged by the client at `POST /auth/one-time-token/verify`.
   * Null without a valid session.
   */
  async oneTimeCode(token: string | null): Promise<string | null> {
    if (!token || token.trim() === '' || !(await this.#session(token))) {
      return null;
    }
    const { token: code } = await this.#auth.api.generateOneTimeToken({
      headers: bearer(token),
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
      await sql`SELECT pg_advisory_xact_lock(hashtext('ub_auth.jwks'))`;
      await this.#auth.api.getJwks();
    });
  }
  /** The login server: the apps of other companies the user allowed on the consent page (docs/auth/login-server.md). */
  async consents(
    userId: string,
  ): Promise<
    { clientId: string; name: string; scopes: string[]; allowedAt: string }[]
  > {
    const rows = await this.#db.asSystem(
      (sql) => sql<
        {
          client_id: string;
          name: string | null;
          scopes: string[] | string;
          allowed_at: Temporal.Instant;
        }[]
      >`
        SELECT c.client_id, c.name, cs.scopes, cs.created_at AS allowed_at
        FROM ub_auth.oauth_consents cs JOIN ub_auth.oauth_clients c ON c.client_id = cs.client_id
        WHERE cs.user_id = ${userId}
        ORDER BY lower(coalesce(c.name, c.client_id))`,
    );
    return rows.map((row) => ({
      clientId: row.client_id,
      name: row.name ?? row.client_id,
      // Better Auth stores the list as a JSON string in the jsonb column.
      scopes: (typeof row.scopes === 'string'
        ? JSON.parse(row.scopes)
        : row.scopes) as string[],
      allowedAt: row.allowed_at.toString(),
    }));
  }

  /**
   * The login server: takes back what the user allowed an app. It must ask again at the next login, and its refresh
   * tokens stop working. An app with a back-channel logout URI is told at once (a logout token naming the user: its
   * tokens for them are refused from now on); without one, its access tokens end with their lifetime (5 minutes, or its
   * API's access_token_seconds, ub_auth.register_client).
   */
  async withdrawConsent(userId: string, clientId: string): Promise<void> {
    const found = await this.#db.asSystem(async (sql) => {
      const deleted = await sql`
        DELETE FROM ub_auth.oauth_consents WHERE user_id = ${userId} AND client_id = ${clientId} RETURNING id`;
      if (deleted.length === 0) return null;
      await sql`
        UPDATE ub_auth.oauth_refresh_tokens SET revoked = now()
        WHERE user_id = ${userId} AND client_id = ${clientId} AND revoked IS NULL`;
      const [client] = await sql<{ uri: string | null }[]>`
        SELECT backchannel_logout_uri AS uri FROM ub_auth.oauth_clients WHERE client_id = ${clientId} AND NOT disabled`;
      return { backchannel: client?.uri ?? null };
    });
    if (!found) {
      throw ApiError.notFound('This app has no access to your account');
    }
    if (found.backchannel)
      await this.#backchannelLogout(found.backchannel, clientId, userId);
  }

  /**
   * A back-channel logout token for one app (OIDC Back-Channel Logout 1.0), naming the user rather than a session:
   * signed with the login server's key, as Better Auth's at the end of a session, posted once (5 seconds at most). A
   * failure is logged, never the user's: their access is taken back here either way.
   */
  async #backchannelLogout(
    uri: string,
    clientId: string,
    userId: string,
  ): Promise<void> {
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
            events: {
              'http://schemas.openid.net/event/backchannel-logout': {},
            },
          },
        },
      });
      const response = await fetch(uri, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({ logout_token: token }),
        signal: AbortSignal.timeout(5000),
        redirect: 'manual',
      });
      if (response.status !== 200 && response.status !== 204) {
        console.warn(
          `Unobase: back-channel logout to ${clientId} (access taken back) answered ${response.status}`,
        );
      }
    } catch (e) {
      console.warn(
        `Unobase: back-channel logout to ${clientId} (access taken back) failed: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Counts a request to one of the backend's own routes for its address (docs/auth/login-server.md, "Limits per
   * address"): 429 \`too_many_requests\` past \`max\` until a minute passes without an allowed one. In
   * \`ub_auth.rate_limits\`, Better Auth's table, its way (a key per address and path), shared by every instance: ours
   * start with \`unobase:\`, since Better Auth's are \`address|path\` too, and its windows are its own.
   */
  async countRequest(
    address: string,
    path: string,
    max: number,
  ): Promise<void> {
    const now = Date.now();
    const windowStart = now - RATE_WINDOW_MS;
    const key = `${RATE_KEY_PREFIX}${address}|${path}`;
    const allowed = await this.#db.asSystem(async (sql) => {
      // One statement: concurrent requests can't all pass a stale count. A refused one doesn't move last_request.
      const [row] = await sql<{ allowed: boolean; count: number }[]>`
        INSERT INTO ub_auth.rate_limits AS r (key, count, last_request) VALUES (${key}, 1, ${now})
        ON CONFLICT (key) DO UPDATE SET
          count = CASE WHEN r.last_request <= ${windowStart} THEN 1 WHEN r.count >= ${max} THEN r.count ELSE r.count + 1 END,
          last_request = CASE WHEN r.last_request <= ${windowStart} OR r.count < ${max} THEN ${now} ELSE r.last_request END
        RETURNING last_request = ${now} AS allowed, count`;
      // A count started again: our rows of addresses gone quiet go too; Better Auth's keep their own windows.
      if (row?.count === 1) {
        await sql`DELETE FROM ub_auth.rate_limits WHERE starts_with(key, ${RATE_KEY_PREFIX}) AND last_request < ${windowStart}`;
      }
      return row?.allowed ?? true;
    });
    if (!allowed) {
      throw new ApiError(
        429,
        'too_many_requests',
        'Too many attempts from this address: wait a minute',
      );
    }
  }

  /** Creates the account and sends the verification email; then a session, unless one must wait. */
  async signup(email: unknown, password: unknown): Promise<Session> {
    const normalized = normalizeEmail(email);
    const valid = validatePassword(password);
    let result;
    try {
      result = await this.#auth.api.signUpEmail({
        body: { email: normalized, password: valid, name: '' },
      });
    } catch (e) {
      if (
        e instanceof APIError &&
        String(e.body?.code).startsWith('USER_ALREADY_EXISTS')
      ) {
        throw new ApiError(
          409,
          'email_taken',
          'An account with this email already exists',
        );
      }
      throw e;
    }
    const user: CurrentUser = {
      id: result.user.id,
      email: result.user.email,
      emailVerified: false,
      roles: [],
      twoFactor: false,
    };
    await this.#db.asSystem((sql) =>
      this.#sendVerification(sql, user.id, user.email),
    );
    return { user, token: this.#requireVerifiedEmail ? null : result.token };
  }

  /** With two-factor on for the account, no session yet: a ticket for the code (docs/auth/two-factor.md). */
  async login(email: unknown, password: unknown): Promise<LoginResult> {
    const normalized =
      typeof email === 'string' ? email.trim().toLowerCase() : '';
    const candidate = typeof password === 'string' ? password : '';
    let headers: Headers;
    let answer: unknown;
    try {
      ({ headers, response: answer } = await this.#auth.api.signInEmail({
        body: { email: normalized, password: candidate },
        returnHeaders: true,
      }));
    } catch (e) {
      if (e instanceof APIError && e.body?.code === 'EMAIL_NOT_VERIFIED') {
        throw new ApiError(
          403,
          'email_not_verified',
          'Confirm your email address first: open the link we sent you',
        );
      }
      if (
        e instanceof APIError &&
        (e.status === 'UNAUTHORIZED' || e.status === 'BAD_REQUEST')
      ) {
        throw new ApiError(
          401,
          'invalid_credentials',
          'Invalid email or password',
        );
      }
      throw e;
    }
    if ((answer as { twoFactorRedirect?: boolean }).twoFactorRedirect) {
      // Better Auth deleted the session and set its two-factor cookie: its value is the ticket.
      const name = (await this.#auth.$context).createAuthCookie(
        TWO_FACTOR_TICKET,
      ).name;
      return { twoFactorRequired: true, ticket: cookieValue(headers, name)! };
    }
    const result = answer as {
      token: string;
      user: { id: string; email: string; emailVerified: boolean };
    };
    return { user: await this.#currentUser(result.user), token: result.token };
  }

  /** The user of a valid, unexpired session token (or session cookie value), or null. */
  async findSession(token: string | null): Promise<CurrentUser | null> {
    return (await this.session(token))?.user ?? null;
  }

  /** The user of a valid session token, and whether the session passed a second step (docs/auth/two-factor.md); or null. */
  async session(token: string | null): Promise<FoundSession | null> {
    if (!token || token.trim() === '') {
      return null;
    }
    const found = await this.#session(token);
    if (!found) {
      return null;
    }
    const twoFactor =
      (found.session as { twoFactor?: boolean | null }).twoFactor === true;
    return {
      user: await this.#currentUser(found.user),
      twoFactor,
      tokenRoles: null,
    };
  }

  async logout(token: string | null): Promise<void> {
    if (!token || token.trim() === '') {
      return;
    }
    const found = await this.#session(token);
    if (!found) {
      return;
    }
    await this.#auth.api.revokeSession({
      body: { token: found.session.token },
      headers: bearer(token),
    });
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
      const { userId, email } = JSON.parse(link.value) as {
        userId: string;
        email: string;
      };
      const [row] = await sql<
        { id: string; email: string; two_factor_enabled: boolean }[]
      >`
        UPDATE ub_auth.users SET email_verified = true, updated_at = now()
        WHERE id = ${userId} AND email = ${email}
        RETURNING id, email, two_factor_enabled`;
      if (!row) {
        throw invalidLink(); // the address changed since the link was sent
      }
      return {
        id: row.id,
        email: row.email,
        emailVerified: true,
        roles: (await ROLES(sql, row.id)).map((r) => r.role),
        twoFactor: row.two_factor_enabled,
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
        throw new ApiError(
          409,
          'already_verified',
          'Your email address is already confirmed',
        );
      }
      if (!(await this.#sendVerification(sql, row.id, row.email))) {
        throw new ApiError(
          429,
          'too_many_requests',
          'An email was just sent: wait a minute before asking again',
        );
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
      const [row] = await sql<
        { id: string }[]
      >`SELECT id FROM ub_auth.users WHERE email = ${normalized} FOR UPDATE`;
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
      await this.#auth.api.requestPasswordReset({
        body: { email: normalized },
      });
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
      await this.#auth.api.resetPassword({
        body: { token, newPassword: valid },
      });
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

  async #currentUser(user: {
    id: string;
    email: string;
    emailVerified: boolean;
  }): Promise<CurrentUser> {
    const [row] = await this.#db.sql<
      { roles: string[]; two_factor: boolean }[]
    >`
      SELECT coalesce((SELECT array_agg(r.role ORDER BY r.role) FROM ub_auth.user_roles r WHERE r.user_id = u.id AND r.app IS NULL), '{}')
               AS roles,
             u.two_factor_enabled AS two_factor
      FROM ub_auth.users u WHERE u.id = ${user.id}`;
    return {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      roles: row?.roles ?? [],
      twoFactor: row?.two_factor ?? false,
    };
  }

  /**
   * Creates a verification link and sends its email (SQL: ub_auth.send_verification_email), in the caller's
   * transaction. False, sending nothing, when one was sent less than a minute ago.
   */
  async #sendVerification(
    sql: TransactionSql,
    userId: string,
    email: string,
  ): Promise<boolean> {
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

/** Better Auth's two-factor errors, as ours. */
async function twoFactorCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (!(e instanceof APIError)) throw e;
    switch (e.body?.code) {
      case 'INVALID_CODE':
      case 'INVALID_BACKUP_CODE':
        throw invalidCode();
      case 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE':
        throw ApiError.badRequest(
          'too_many_attempts',
          'Too many wrong codes: log in again',
        );
      case 'ACCOUNT_TEMPORARILY_LOCKED':
        throw tooManyCodes();
      case 'INVALID_TWO_FACTOR_COOKIE':
        throw invalidTicket();
      case 'TOTP_ALREADY_ENABLED':
        throw new ApiError(
          409,
          'already_enabled',
          'Two-factor authentication is already on',
        );
      case 'TOTP_NOT_ENABLED':
      case 'BACKUP_CODES_NOT_ENABLED':
      case 'TWO_FACTOR_NOT_ENABLED':
        throw new ApiError(
          409,
          'not_enabled',
          'Two-factor authentication is not on',
        );
      case 'INVALID_PASSWORD':
        throw ApiError.badRequest('invalid_password', 'Wrong password');
      case 'UNAUTHORIZED':
        throw ApiError.unauthorized();
    }
    if (e.status === 'CONFLICT') throw invalidCode(); // the same recovery code used twice at once
    throw e;
  }
}

/** A cookie's value among a response's Set-Cookie headers, as sent (still URL-encoded). */
function cookieValue(headers: Headers, name: string): string | undefined {
  for (const set of headers.getSetCookie()) {
    const pair = set.split(';')[0]!;
    const at = pair.indexOf('=');
    if (pair.slice(0, at) === name && at < pair.length - 1)
      return pair.slice(at + 1);
  }
  return undefined;
}

/** The verification row of a ticket: its signed value without the signature. */
function ticketIdentifier(ticket: string): string {
  let value: string;
  try {
    value = decodeURIComponent(ticket);
  } catch {
    return '';
  }
  return value.slice(0, Math.max(value.lastIndexOf('.'), 0));
}

function invalidTicket(): ApiError {
  return ApiError.badRequest(
    'invalid_ticket',
    'This login has expired or was used: log in again',
  );
}

function tooManyCodes(): ApiError {
  return new ApiError(
    429,
    'too_many_attempts',
    'Too many wrong codes: try again in 15 minutes',
  );
}

/** Better Auth's passkey errors, as ours. */
async function passkeyCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (!(e instanceof APIError)) throw e;
    switch (e.body?.code) {
      case 'SESSION_NOT_FRESH':
        throw new ApiError(
          403,
          'session_not_fresh',
          'Log in again to add a passkey',
        );
      case 'CHALLENGE_NOT_FOUND':
        throw invalidFlow();
      case 'PASSKEY_NOT_FOUND':
      case 'AUTHENTICATION_FAILED':
        throw new ApiError(
          401,
          'invalid_passkey',
          'This passkey cannot log in here',
        );
      case 'FAILED_TO_VERIFY_REGISTRATION':
      case 'YOU_ARE_NOT_ALLOWED_TO_REGISTER_THIS_PASSKEY':
        throw ApiError.badRequest(
          'invalid_passkey',
          'The device did not make a valid passkey',
        );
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
  if (
    typeof response !== 'object' ||
    response === null ||
    typeof (response as { id?: unknown }).id !== 'string'
  ) {
    throw ApiError.badRequest(
      'invalid_body',
      'response must be the credential from the browser (its toJSON())',
    );
  }
  return response as Record<string, unknown>;
}

function passkeyName(name: unknown): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed === '' || trimmed.length > PASSKEY_NAME_LENGTH) {
    throw ApiError.badRequest(
      'invalid_name',
      `The name must have 1 to ${PASSKEY_NAME_LENGTH} characters`,
    );
  }
  return trimmed;
}

function invalidFlow(): ApiError {
  return ApiError.badRequest(
    'invalid_flow',
    'This passkey request has expired or was used: start again',
  );
}

function passkeyNotFound(): ApiError {
  return new ApiError(404, 'not_found', 'No such passkey');
}

function invalidCode(): ApiError {
  return ApiError.badRequest(
    'invalid_code',
    'This code is wrong or has expired',
  );
}

function invalidLink(): ApiError {
  return ApiError.badRequest(
    'invalid_token',
    'This link is invalid or has expired',
  );
}

function normalizeEmail(email: unknown): string {
  const normalized =
    typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!EMAIL.test(normalized)) {
    throw ApiError.badRequest(
      'invalid_email',
      'A valid email address is required',
    );
  }
  return normalized;
}

function validatePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw ApiError.badRequest(
      'weak_password',
      `The password must have at least ${MIN_PASSWORD_LENGTH} characters`,
    );
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw ApiError.badRequest(
      'password_too_long',
      `The password must have at most ${MAX_PASSWORD_LENGTH} characters`,
    );
  }
  return password;
}
