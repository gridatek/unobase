/**
 * The user's own account (docs/auth/account.md): name and picture, password, email address, sessions, deleting it. On a real
 * server and PostgreSQL migrated by Flyway with the demo's db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { type TestResponse } from './browser.ts';
import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const NEW_PASSWORD = 'another-horse-battery';
const APP = 'https://app.example.com';

let db: Database;
let server: RunningServer;

before(async () => {
  db = await startDatabase();
  server = await start({
    env: {
      ...db.env(),
      'frontend.url': APP,
      'auth.two-factor.enabled': 'true',
      'auth.two-factor.issuer': 'localhost',
      'auth.email-login.enabled': 'true',
      'auth.email-login.signup': 'true',
    },
  });
});

after(async () => {
  await server?.close();
  await db?.stop();
});

class Api {
  token: string | undefined;
  readonly agent: string;

  constructor(token?: string, agent = 'test') {
    this.token = token;
    this.agent = agent;
  }

  async #call(method: string, path: string, body?: unknown): Promise<TestResponse> {
    const headers: Record<string, string> = { 'User-Agent': this.agent };
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return (await fetch(`http://localhost:${server.port}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })) as TestResponse;
  }

  get = (path: string) => this.#call('GET', path);
  post = (path: string, body: unknown = {}) => this.#call('POST', path, body);
  patch = (path: string, body: unknown) => this.#call('PATCH', path, body);
  delete = (path: string, body?: unknown) => this.#call('DELETE', path, body);
}

const uniqueEmail = () => `user-${randomUUID()}@example.com`;

async function newUser(agent?: string): Promise<{ id: string; email: string; api: Api }> {
  const email = uniqueEmail();
  const { user, token } = await (await new Api().post('/auth/signup', { email, password: PASSWORD })).json();
  await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${user.id}`;
  return { id: user.id, email, api: new Api(token, agent) };
}

const login = async (email: string, password = PASSWORD, agent = 'test') =>
  new Api(undefined, agent).post('/auth/login', { email, password });

/** A user of the email login: no password. */
async function withoutPassword(): Promise<{ id: string; email: string; api: Api }> {
  const email = uniqueEmail();
  await new Api().post('/auth/email-login', { email });
  const [mail] = await emailsTo(email);
  const code = /\d{6}/.exec(mail!.text)![0];
  const { user, token } = await (await new Api().post('/auth/email-login/verify', { email, code })).json();
  return { id: user.id, email, api: new Api(token) };
}

async function emailsTo(address: string): Promise<{ subject: string; text: string }[]> {
  const rows = await db.owner<{ payload: { subject: string; text: string } }[]>`
    SELECT payload FROM ub.jobs WHERE kind = 'send_email' AND payload ->> 'to' = ${address} ORDER BY id`;
  return rows.map((r) => r.payload);
}

const lastEmail = async (address: string) => (await emailsTo(address)).at(-1);
const linkIn = (text: string) => new URL(/https?:\/\/\S+/.exec(text)![0]);

async function refused(answer: TestResponse, status: number, error: string): Promise<void> {
  assert.equal(answer.status, status, await answer.clone().text());
  assert.equal((await answer.json()).error, error);
}

describe('name and picture', () => {
  test('signing up with a name', async () => {
    const answer = await new Api().post('/auth/signup', { email: uniqueEmail(), password: PASSWORD, name: ' Ada Lovelace ' });
    const { user, token } = await answer.json();
    assert.equal(user.name, 'Ada Lovelace');
    assert.equal(user.image, null);
    assert.deepEqual(await (await new Api(token).get('/auth/me')).json(), user);
  });

  test('changing them, each on its own', async () => {
    const { api } = await newUser();
    assert.equal((await (await api.get('/auth/me')).json()).name, '');
    const named = await api.patch('/auth/me', { name: 'Ada' });
    assert.equal(named.status, 200);
    assert.equal((await named.json()).name, 'Ada');
    const pictured = await (await api.patch('/auth/me', { image: 'https://example.com/ada.png' })).json();
    assert.deepEqual([pictured.name, pictured.image], ['Ada', 'https://example.com/ada.png']);
    assert.equal((await (await api.patch('/auth/me', { image: null })).json()).image, null);
    assert.equal((await (await api.get('/auth/me')).json()).name, 'Ada');
  });

  test('nothing else, and nothing wrong', async () => {
    const { api, email } = await newUser();
    await refused(await api.patch('/auth/me', { name: 'x'.repeat(201) }), 400, 'invalid_name');
    await refused(await api.patch('/auth/me', { name: 5 }), 400, 'invalid_name');
    await refused(await api.patch('/auth/me', { image: 'javascript:alert(1)' }), 400, 'invalid_image');
    await refused(await api.patch('/auth/me', { email: uniqueEmail(), emailVerified: true }), 400, 'invalid_body');
    assert.equal((await (await api.get('/auth/me')).json()).email, email);
    await refused(await new Api().patch('/auth/me', { name: 'Ada' }), 401, 'unauthorized');
  });
});

describe('changing the password', () => {
  test('needs the current one; the other sessions end, this one stays; an email tells the user', async () => {
    const { api, email } = await newUser();
    const other = new Api((await (await login(email)).json()).token);
    await refused(await api.post('/auth/change-password', { newPassword: NEW_PASSWORD }), 400, 'password_required');
    await refused(
      await api.post('/auth/change-password', { password: 'wrong-password', newPassword: NEW_PASSWORD }),
      400,
      'invalid_password',
    );
    await refused(await api.post('/auth/change-password', { password: PASSWORD, newPassword: 'short' }), 400, 'weak_password');
    assert.equal((await other.get('/auth/me')).status, 200);

    assert.equal((await api.post('/auth/change-password', { password: PASSWORD, newPassword: NEW_PASSWORD })).status, 204);
    assert.equal((await api.get('/auth/me')).status, 200);
    assert.equal((await other.get('/auth/me')).status, 401);
    assert.equal((await login(email)).status, 401);
    assert.equal((await login(email, NEW_PASSWORD)).status, 200);
    assert.equal((await lastEmail(email))!.subject, 'Your password was changed');
  });

  test('a user without one sets one, with a recent login', async () => {
    const { api, email } = await withoutPassword();
    await db.owner`UPDATE ub.sessions SET created_at = now() - interval '2 days' WHERE token = ${api.token!}`;
    await refused(await api.post('/auth/change-password', { newPassword: NEW_PASSWORD }), 403, 'session_not_fresh');
    await db.owner`UPDATE ub.sessions SET created_at = now() WHERE token = ${api.token!}`;
    assert.equal((await api.post('/auth/change-password', { newPassword: NEW_PASSWORD })).status, 204);
    assert.equal((await login(email, NEW_PASSWORD)).status, 200);
  });
});

describe('changing the email address', () => {
  test('a link to the new address changes it; the old one is told', async () => {
    const { api, email } = await newUser();
    const next = uniqueEmail();
    await refused(await api.post('/auth/change-email', { email: next }), 400, 'password_required');
    await refused(await api.post('/auth/change-email', { email: 'nonsense', password: PASSWORD }), 400, 'invalid_email');
    await refused(await api.post('/auth/change-email', { email: next, password: 'wrong-password' }), 400, 'invalid_password');
    await refused(await api.post('/auth/change-email', { email, password: PASSWORD }), 409, 'same_email');
    assert.equal((await emailsTo(next)).length, 0);

    assert.equal((await api.post('/auth/change-email', { email: next.toUpperCase(), password: PASSWORD })).status, 204);
    assert.equal((await (await api.get('/auth/me')).json()).email, email, 'not before the link is opened');
    const mail = (await lastEmail(next))!;
    assert.equal(mail.subject, 'Confirm your new email address');
    const link = linkIn(mail.text);
    assert.equal(link.origin + link.pathname, `${APP}/verify-email`);

    const opened = await new Api().post('/auth/verify-email', { token: link.searchParams.get('token') });
    assert.equal(opened.status, 200);
    const user = await opened.json();
    assert.deepEqual([user.email, user.emailVerified], [next, true]);
    assert.equal((await (await api.get('/auth/me')).json()).email, next);
    assert.equal((await login(next)).status, 200);
    assert.equal((await login(email)).status, 401);
    const told = (await lastEmail(email))!;
    assert.equal(told.subject, 'Your email address was changed');
    assert.match(told.text, new RegExp(next));
    await refused(await new Api().post('/auth/verify-email', { token: link.searchParams.get('token') }), 400, 'invalid_token');
  });

  test('to an address with an account: its owner is told, the answer says nothing', async () => {
    const { api } = await newUser();
    const taken = await newUser();
    assert.equal((await api.post('/auth/change-email', { email: taken.email, password: PASSWORD })).status, 204);
    assert.equal((await lastEmail(taken.email))!.subject, 'You already have an account');
  });

  test('taken between the email and the click: refused, nothing changed', async () => {
    const { api, email } = await newUser();
    const next = uniqueEmail();
    await api.post('/auth/change-email', { email: next, password: PASSWORD });
    const token = linkIn((await lastEmail(next))!.text).searchParams.get('token');
    await new Api().post('/auth/signup', { email: next, password: PASSWORD });
    await refused(await new Api().post('/auth/verify-email', { token }), 409, 'email_taken');
    assert.equal((await (await api.get('/auth/me')).json()).email, email);
  });

  test('one email a minute, and only the last link works', async () => {
    const { api } = await newUser();
    const [first, second] = [uniqueEmail(), uniqueEmail()];
    await api.post('/auth/change-email', { email: first, password: PASSWORD });
    await refused(await api.post('/auth/change-email', { email: second, password: PASSWORD }), 429, 'too_many_requests');
    await db.owner`UPDATE ub.verifications SET created_at = now() - interval '2 minutes'`;
    assert.equal((await api.post('/auth/change-email', { email: second, password: PASSWORD })).status, 204);
    const token = linkIn((await lastEmail(first))!.text).searchParams.get('token');
    await refused(await new Api().post('/auth/verify-email', { token }), 400, 'invalid_token');
  });
});

test('a user whose login provider gave no address: nothing is sent to the made-up one, and they give theirs', async () => {
  const { api, id } = await newUser();
  const madeUp = `${id}@tiktok.placeholder.invalid`;
  await db.owner`UPDATE ub.users SET email = ${madeUp}, email_verified = false WHERE id = ${id}`;
  await refused(await api.post('/auth/resend-verification'), 409, 'no_email');
  assert.equal((await api.post('/auth/change-password', { password: PASSWORD, newPassword: NEW_PASSWORD })).status, 204);
  const email = uniqueEmail();
  assert.equal((await api.post('/auth/change-email', { email, password: NEW_PASSWORD })).status, 204);
  const token = linkIn((await lastEmail(email))!.text).searchParams.get('token');
  assert.equal((await (await new Api().post('/auth/verify-email', { token })).json()).email, email);
  assert.deepEqual(await emailsTo(madeUp), []);
});

describe('sessions', () => {
  test('listed with their device, without their token', async () => {
    const { api, email } = await newUser();
    const phone = new Api((await (await login(email, PASSWORD, 'Phone/1.0')).json()).token);
    const list = await (await api.get('/auth/sessions')).json();
    assert.equal(list.length, 2);
    assert.deepEqual(Object.keys(list[0]).sort(), [
      'createdAt', 'current', 'expiresAt', 'id', 'ipAddress', 'lastSeenAt', 'userAgent',
    ]);
    assert.equal(list.filter((s: { current: boolean }) => s.current).length, 1);
    const other = list.find((s: { current: boolean }) => !s.current);
    assert.equal(other.userAgent, 'Phone/1.0');
    assert.match(other.ipAddress, /127\.0\.0\.1|::1|0000/);

    assert.equal((await api.delete(`/auth/sessions/${other.id}`)).status, 204);
    assert.equal((await phone.get('/auth/me')).status, 401);
    assert.equal((await api.get('/auth/me')).status, 200);
  });

  test("another user's session: not found", async () => {
    const [mine, theirs] = [await newUser(), await newUser()];
    const [session] = await (await theirs.api.get('/auth/sessions')).json();
    await refused(await mine.api.delete(`/auth/sessions/${session.id}`), 404, 'not_found');
    await refused(await mine.api.delete('/auth/sessions/nonsense'), 404, 'not_found');
    assert.equal((await theirs.api.get('/auth/me')).status, 200);
  });

  test('every other one at once', async () => {
    const { api, email } = await newUser();
    const others = await Promise.all([1, 2].map(async () => new Api((await (await login(email)).json()).token)));
    assert.equal((await api.delete('/auth/sessions')).status, 204);
    for (const other of others) assert.equal((await other.get('/auth/me')).status, 401);
    assert.equal((await api.get('/auth/me')).status, 200);
  });
});

describe('deleting the account', () => {
  test('needs the password; the user, their sessions, rows and files are gone; an email says so', async () => {
    const { api, email, id } = await newUser();
    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'hello.txt');
    const uploaded = await fetch(`http://localhost:${server.port}/storage/files`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${api.token}` },
      body: form,
    });
    assert.equal(uploaded.status, 201);
    const [file] = await db.owner<{ path: string }[]>`SELECT path FROM ub.files WHERE owner_id = ${id}`;
    assert.ok(await server.storage.get(file!.path));

    await refused(await api.post('/auth/delete-account', {}), 400, 'password_required');
    await refused(await api.post('/auth/delete-account', { password: 'wrong-password' }), 400, 'invalid_password');
    assert.equal((await api.post('/auth/delete-account', { password: PASSWORD })).status, 204);
    assert.equal((await api.get('/auth/me')).status, 401);
    assert.equal((await login(email)).status, 401);
    assert.equal((await db.owner`SELECT 1 FROM ub.users WHERE id = ${id}`).length, 0);
    assert.equal(await server.storage.get(file!.path).catch(() => null), null);
    assert.equal((await lastEmail(email))!.subject, 'Your account was deleted');
  });

  test('without a password: a recent login', async () => {
    const { api, id } = await withoutPassword();
    await db.owner`UPDATE ub.sessions SET created_at = now() - interval '2 days' WHERE token = ${api.token!}`;
    await refused(await api.post('/auth/delete-account'), 403, 'session_not_fresh');
    await db.owner`UPDATE ub.sessions SET created_at = now() WHERE token = ${api.token!}`;
    assert.equal((await api.post('/auth/delete-account')).status, 204);
    assert.equal((await db.owner`SELECT 1 FROM ub.users WHERE id = ${id}`).length, 0);
  });

  test('with two-factor on: a code too', async () => {
    const { api, id } = await newUser();
    const { secret } = await (await api.post('/auth/two-factor/setup', { password: PASSWORD })).json();
    assert.equal((await api.post('/auth/two-factor/enable', { code: totp(secret) })).status, 200);
    await db.owner`DELETE FROM ub.verifications WHERE identifier LIKE 'totp-used:%'`;
    await refused(await api.post('/auth/delete-account', { password: PASSWORD }), 400, 'code_required');
    assert.equal((await api.post('/auth/delete-account', { password: PASSWORD, code: totp(secret) })).status, 204);
    assert.equal((await db.owner`SELECT 1 FROM ub.users WHERE id = ${id}`).length, 0);
  });

  test("the project's rows that must stay refuse it", async () => {
    await db.owner`CREATE TABLE public.invoices (user_id uuid NOT NULL CONSTRAINT invoices_user REFERENCES ub.users (id))`;
    try {
      const { api, id } = await newUser();
      await db.owner`INSERT INTO public.invoices VALUES (${id})`;
      const answer = await api.post('/auth/delete-account', { password: PASSWORD });
      assert.equal(answer.status, 409);
      assert.equal((await answer.json()).error, 'account_in_use');
      assert.equal((await api.get('/auth/me')).status, 200, 'still logged in');
    } finally {
      await db.owner`DROP TABLE public.invoices`;
    }
  });
});
