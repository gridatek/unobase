/**
 * A browser with Better Auth's own client (`better-auth/client`), as a builder's page has it: it keeps the cookies and
 * sends its page's origin. The endpoints it calls are Better Auth's, on an Unobase backend.
 */
import assert from 'node:assert/strict';

import { type Database, RealtimeSocket } from '@unobase/testing';
import { createAuthClient } from 'better-auth/client';
import { adminClient, emailOTPClient, twoFactorClient } from 'better-auth/client/plugins';

import { totp } from './totp.ts';

export class Device {
  readonly cookies = new Map<string, string>();
  readonly base: string;
  readonly origin: string;
  readonly agent: string;
  readonly auth;

  constructor(base: string, origin: string, agent = 'test') {
    this.base = base;
    this.origin = origin;
    this.agent = agent;
    this.auth = createAuthClient({
      baseURL: base,
      fetchOptions: { customFetchImpl: (url, init) => this.fetch(String(url), init) },
      plugins: [twoFactorClient(), emailOTPClient(), adminClient()],
    });
  }

  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('Origin', this.origin);
    headers.set('User-Agent', this.agent);
    if (this.cookies.size > 0) {
      headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    }
    const response = await fetch(new URL(url, this.base), { ...init, headers, redirect: 'manual' });
    for (const cookie of response.headers.getSetCookie()) {
      const [name, ...value] = cookie.split(';')[0]!.split('=');
      if (/max-age=0/i.test(cookie)) this.cookies.delete(name!);
      else this.cookies.set(name!, value.join('='));
    }
    return response;
  };

  /** An SQL function, or any other endpoint of the backend, with the same cookie. */
  post = (path: string, body: unknown = {}) =>
    this.fetch(path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
}

export interface Email {
  subject: string;
  text: string;
  html: string | null;
}

/** The emails queued for an address, oldest first: they are sent from SQL, by the job queue. */
export async function emailsTo(db: Database, address: string): Promise<Email[]> {
  const emails = await db.owner<Email[]>`
    SELECT payload ->> 'subject' AS subject, payload ->> 'text' AS text, payload ->> 'html' AS html FROM ub.jobs
    WHERE kind = 'send_email' AND payload ->> 'to' = ${address} ORDER BY created_at, id`;
  return [...emails];
}

/** The 6 digits of the last email to an address. */
export async function codeFor(db: Database, address: string): Promise<string> {
  return /\b\d{6}\b/.exec((await emailsTo(db, address)).at(-1)!.text)![0];
}

/** Lets another email of a kind leave at once: one a minute per address. */
export const aMinuteLater = (db: Database) =>
  db.owner`UPDATE ub.verifications SET created_at = created_at - interval '2 minutes'`;

/** Each authenticator code works once, and only 3 are valid at a time: the tests forget the used ones. */
const forgetUsedCodes = (db: Database) =>
  db.owner`DELETE FROM ub.verifications WHERE identifier LIKE 'totp-used:%'`;

/** Its realtime connection, logged in by the cookie. */
export function socketOf({ cookies, base }: Device): RealtimeSocket {
  const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  return new RealtimeSocket(Number(new URL(base).port), { Cookie: cookie, Origin: base });
}

/**
 * Turns two-factor on, with the user's password if they have one: the secret (for codes) and the backup codes. Their
 * address is confirmed first, as it must be.
 */
export async function enableTwoFactor(
  db: Database,
  { auth }: Device,
  password?: string,
): Promise<{ secret: string; backupCodes: string[] }> {
  const { id } = (await auth.getSession()).data!.user;
  await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${id}`;
  const { data, error } = await auth.twoFactor.enable({ password } as { password: string });
  assert.equal(error, null);
  const { totpURI, backupCodes } = data as { totpURI: string; backupCodes: string[] };
  const secret = new URL(totpURI).searchParams.get('secret')!;
  assert.equal((await auth.twoFactor.verifyTotp({ code: totp(secret) })).error, null);
  await forgetUsedCodes(db);
  return { secret, backupCodes };
}
