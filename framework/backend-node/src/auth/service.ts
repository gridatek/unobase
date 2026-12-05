import type { UnobaseConfig } from '../config.ts';
import type { CurrentUser } from '../context.ts';
import type { Db } from '../db.ts';
import { ApiError } from '../errors.ts';
import { hashPassword, MAX_PASSWORD_BYTES, verifyPassword } from './passwords.ts';
import { hashToken, newToken } from './tokens.ts';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MIN_PASSWORD_LENGTH = 8;

export interface Session {
  user: CurrentUser;
  token: string;
}

/**
 * Email + password authentication with server-side sessions stored in `auth.sessions` (AuthService.java).
 * Session tokens are random; only their SHA-256 hash is stored.
 */
export class AuthService {
  readonly #db: Db;
  readonly #sessionDays: number;
  readonly #logoutListeners: ((tokenHash: string) => void)[] = [];
  #dummyHash: Promise<string> | undefined;

  constructor(db: Db, auth: UnobaseConfig['auth']) {
    this.#db = db;
    this.#sessionDays = auth.sessionDays;
  }

  async signup(email: unknown, password: unknown): Promise<Session> {
    const normalized = normalizeEmail(email);
    const valid = validatePassword(password);
    const hash = await hashPassword(valid);

    const rows = await this.#db.sql<{ id: string }[]>`
      INSERT INTO auth.users (email, password_hash)
      VALUES (${normalized}, ${hash})
      ON CONFLICT (email) DO NOTHING
      RETURNING id`;
    if (rows.length === 0) {
      throw new ApiError(409, 'email_taken', 'An account with this email already exists');
    }
    const user = { id: rows[0]!.id, email: normalized };
    return { user, token: await this.#createSession(user.id) };
  }

  async login(email: unknown, password: unknown): Promise<Session> {
    const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const [found] = await this.#db.sql<{ id: string; email: string; password_hash: string }[]>`
      SELECT id, email, password_hash FROM auth.users WHERE email = ${normalized}`;

    const candidate = typeof password === 'string' ? password : '';
    // Always run the hash check, so response time does not reveal whether the email exists.
    const matches = await verifyPassword(candidate, found?.password_hash ?? (await this.#dummy()));
    if (!found || !matches) {
      throw new ApiError(401, 'invalid_credentials', 'Invalid email or password');
    }
    return { user: { id: found.id, email: found.email }, token: await this.#createSession(found.id) };
  }

  /** The user of a valid, unexpired session token, or null. */
  async findSession(token: string | null): Promise<CurrentUser | null> {
    if (!token || token.trim() === '') {
      return null;
    }
    const [user] = await this.#db.sql<CurrentUser[]>`
      SELECT u.id, u.email
      FROM auth.sessions s
      JOIN auth.users u ON u.id = s.user_id
      WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now()`;
    return user ? { id: user.id, email: user.email } : null;
  }

  async logout(token: string | null): Promise<void> {
    if (!token || token.trim() === '') {
      return;
    }
    const tokenHash = hashToken(token);
    await this.#db.sql`DELETE FROM auth.sessions WHERE token_hash = ${tokenHash}`;
    for (const listener of this.#logoutListeners) {
      listener(tokenHash);
    }
  }

  /** Called after a logout with the SHA-256 of the session token (the realtime streams of that session close). */
  onLogout(listener: (tokenHash: string) => void): void {
    this.#logoutListeners.push(listener);
  }

  async #createSession(userId: string): Promise<string> {
    const token = newToken();
    await this.#db.sql`
      INSERT INTO auth.sessions (user_id, token_hash, expires_at)
      VALUES (${userId}, ${hashToken(token)}, now() + make_interval(days => ${this.#sessionDays}))`;
    return token;
  }

  #dummy(): Promise<string> {
    return (this.#dummyHash ??= hashPassword('unobase-dummy-password'));
  }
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
