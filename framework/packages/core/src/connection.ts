/** Node's and postgres.js's codes when nothing answers (Docker takes a connection and closes it). */
const UNREACHABLE = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'CONNECTION_CLOSED',
  'CONNECT_TIMEOUT',
]);

/** Node's codes for a server's certificate it doesn't take (db.ssl: verify-full). */
const CERTIFICATE = /^(CERT_|SELF_SIGNED_|DEPTH_ZERO_|UNABLE_TO_|ERR_TLS_CERT_)/;

/**
 * Why a connection to PostgreSQL failed: nothing answers, its certificate isn't accepted, or it refuses the account or
 * the database. Null: any other error.
 */
export function connectionProblem(e: unknown): 'unreachable' | 'certificate' | 'refused' | null {
  const { code } = e as { code?: unknown };
  if (typeof code !== 'string') return null;
  if (UNREACHABLE.has(code)) return 'unreachable';
  if (CERTIFICATE.test(code)) return 'certificate';
  return code === '28P01' || code === '28000' || code === '3D000' ? 'refused' : null;
}
