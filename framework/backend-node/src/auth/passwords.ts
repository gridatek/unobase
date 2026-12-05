import bcrypt from 'bcryptjs';

/**
 * Password hashes in the Spring Security format (DelegatingPasswordEncoder), so both backends read the same
 * `ub_auth.users.password_hash`: `{bcrypt}` followed by a bcrypt hash, cost 10. Spring accepts the `$2b$` hashes written
 * here, and these functions accept Spring's `$2a$` hashes.
 */
const PREFIX = '{bcrypt}';
const COST = 10;
/** bcrypt only reads the first 72 bytes of a password. */
export const MAX_PASSWORD_BYTES = 72;

export async function hashPassword(password: string): Promise<string> {
  return PREFIX + (await bcrypt.hash(password, COST));
}

/** True if `password` matches `stored`. Unknown formats and over-long passwords never match. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored.startsWith(PREFIX) || Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return false;
  }
  try {
    return await bcrypt.compare(password, stored.slice(PREFIX.length));
  } catch {
    return false;
  }
}
