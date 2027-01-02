/**
 * The users an app already had, with their passwords (docs/auth/existing-users.md): copied by the SQL of the guide, checked by
 * the project's function at the first login, then as every other. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';

import { email as emailFeature } from '@unobase/email';
import { jobs } from '@unobase/jobs';
import { rpc } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import bcrypt from 'bcrypt';

import { auth } from '../src/index.ts';
import { Device, emailsTo } from './device.ts';

const APP = 'https://app.example.com';
const PASSWORD = 'as in the old app';
/** Better Auth's: a salt and a key, in hex. */
const OWN = /^[0-9a-f]{32}:[0-9a-f]{128}$/;

let db: Database;
let server: RunningServer;
let guide: string;
let checking = 0;
let most = 0;
let checked: string[] = [];
/** What the project's function takes more than bcrypt. */
let slower = 0;

before(async () => {
  db = await startDatabase();
  guide = await readFile(new URL('../../../../docs/auth/existing-users.md', import.meta.url), 'utf8');
  server = await start({
    env: { ...db.env(), 'frontends.web.url': APP },
    features: [
      auth({
        verifyOldPassword: async ({ hash, password }) => {
          most = Math.max(most, ++checking);
          checked.push(hash);
          await new Promise((r) => setTimeout(r, slower));
          try {
            return await bcrypt.compare(password, hash.replace(/^\$2y\$/, '$2b$'));
          } finally {
            checking--;
          }
        },
      }),
      rpc(),
      jobs(),
      emailFeature(),
    ],
  });
});

after(async () => {
  await server?.close();
  await db?.stop();
});

const logIn = async (email: string, password = PASSWORD) => {
  const { data, error } = await new Device(`http://localhost:${server.port}`, APP).auth.signIn.email({ email, password });
  return error ? { status: error.status, code: error.code } : { user: data.user };
};
const hashOf = async (email: string) =>
  (await db.owner`SELECT a.password FROM ub.accounts a JOIN ub.users u ON u.id = a.user_id WHERE u.email = ${email}`)[0]!['password'] as string;
const WRONG = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' };

async function broughtOver(hash: string): Promise<string> {
  const id = randomUUID();
  const email = `${id}@example.com`;
  await db.owner`INSERT INTO ub.users (id, name, email, email_verified) VALUES (${id}, 'Ada', ${email}, true)`;
  await db.owner`INSERT INTO ub.accounts (account_id, provider_id, user_id, password, updated_at) VALUES (${id}, 'credential', ${id}, ${hash}, now())`;
  return email;
}

test("the guide's migration: the users of the app log in with their passwords, the address confirmed or not", async () => {
  const hash = await bcrypt.hash(PASSWORD, 10);
  await db.owner`
    CREATE TABLE public.users (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text, email text NOT NULL, password_hash text,
      confirmed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())`;
  await db.owner`
    INSERT INTO public.users (name, email, password_hash, confirmed_at) VALUES
      ('Ada', 'Ada@Old.example', ${hash.replace('$2b$', '$2y$')}, now()),
      (NULL, 'bob@old.example', ${hash.replace('$2b$', '$2a$')}, NULL),
      ('Eve', 'eve@old.example', NULL, now())`;
  await db.owner.unsafe(/```sql\n(-- unobase\/db\/migrations.*?)```/s.exec(guide)![1]!);

  const ada = await logIn('ada@old.example');
  assert.deepEqual([ada.user?.name, ada.user?.emailVerified], ['Ada', true]);
  const bob = await logIn('bob@old.example');
  assert.deepEqual([bob.user?.name, bob.user?.emailVerified], ['', false]);
  assert.deepEqual(await logIn('eve@old.example'), WRONG, 'she had no password');
  const [row] = await db.owner`SELECT user_id FROM public.users WHERE email = 'Ada@Old.example'`;
  assert.equal(ada.user!.id, row!['user_id']);
  assert.deepEqual(await emailsTo(db, 'ada@old.example'), []);
});

test("the guide's commands for Supabase: its users keep their ids and their passwords", async () => {
  await db.owner`CREATE SCHEMA auth`;
  await db.owner`
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email varchar, encrypted_password varchar, email_confirmed_at timestamptz,
      raw_user_meta_data jsonb, is_sso_user boolean NOT NULL DEFAULT false, deleted_at timestamptz, created_at timestamptz)`;
  const [ada, guest, left, company, google] = Array.from({ length: 5 }, () => randomUUID());
  const hash = (await bcrypt.hash(PASSWORD, 10)).replace('$2b$', '$2a$');
  await db.owner`
    INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data, is_sso_user, deleted_at, created_at) VALUES
      (${ada!}, 'ada@supabase.example', ${hash}, now(), '{"full_name": "Ada"}', false, NULL, '2024-01-02'),
      (${guest!}, NULL, '', NULL, '{}', false, NULL, now()),
      (${left!}, 'left@supabase.example', ${hash}, now(), '{}', false, now(), now()),
      (${company!}, 'ada@supabase.example', NULL, now(), '{}', true, NULL, now()),
      (${google!}, 'google@supabase.example', '', now(), '{"name": "Gia"}', false, NULL, now())`;
  const from = [...guide.matchAll(/\\copy \((SELECT .*?)\) TO (\S+)/g)];
  const to = [...guide.matchAll(/\\copy (ub\.\w+ \(.*?\)) FROM (\S+)/g)];
  assert.deepEqual([from.length, to.map(([, , file]) => file)], [2, from.map(([, , file]) => file)]);
  for (const [i, [, select]] of from.entries()) await db.owner.unsafe(`INSERT INTO ${to[i]![1]} ${select}`);

  const { user } = await logIn('ada@supabase.example');
  assert.deepEqual([user?.id, user?.name, user?.emailVerified, user?.createdAt.getFullYear()], [ada, 'Ada', true, 2024]);
  const copied = await db.owner`SELECT id, name FROM ub.users WHERE id = ANY (${[guest!, left!, company!, google!]})`;
  assert.deepEqual(copied.map((u) => [u['id'], u['name']]), [[google, 'Gia']]);
});

test("at the first right password, the hash becomes Better Auth's: the project's function isn't asked again", async () => {
  const old = await bcrypt.hash(PASSWORD, 10);
  const email = await broughtOver(old);
  const other = await broughtOver(old);
  checked = [];
  assert.deepEqual(await logIn(email, 'not this one'), WRONG);
  assert.equal(await hashOf(email), old);
  // Two at the same moment.
  for (const { user } of await Promise.all([logIn(email), logIn(email)])) assert.equal(user?.email, email);
  assert.match(await hashOf(email), OWN);
  assert.equal(await hashOf(other), old, 'only the account that logged in is upgraded');
  const asked = checked.length;
  assert.equal((await logIn(email)).user?.email, email);
  assert.deepEqual(await logIn(email, 'not this one'), WRONG);
  assert.equal(checked.length, asked);
});

test('a right password anywhere else too, and only when the function says true', async () => {
  const email = await broughtOver(await bcrypt.hash(PASSWORD, 10));
  const device = new Device(`http://localhost:${server.port}`, APP);
  await device.auth.signIn.email({ email, password: PASSWORD });
  // As an app that has a session already: the old hash is asked by the change of password.
  await db.owner`UPDATE ub.accounts SET password = ${await bcrypt.hash(PASSWORD, 10)} WHERE account_id = (SELECT id::text FROM ub.users WHERE email = ${email})`;
  const { error } = await device.auth.changePassword({ currentPassword: PASSWORD, newPassword: 'a new one for Ada' });
  assert.equal(error, null);
  assert.equal((await logIn(email, 'a new one for Ada')).user?.email, email);
  assert.deepEqual(await logIn(email), WRONG);
});

test("the time of a refused login doesn't tell who was brought over, nor who has an account", async () => {
  const old = await broughtOver(await bcrypt.hash(PASSWORD, 10));
  const own = await broughtOver(await bcrypt.hash(PASSWORD, 10));
  await logIn(own);
  assert.match(await hashOf(own), OWN);
  slower = 400;
  try {
    for (const email of [old, own, 'nobody@example.com']) {
      const began = performance.now();
      assert.deepEqual(await logIn(email, 'not this one'), WRONG);
      const seconds = (performance.now() - began) / 1000;
      // Up to a second more, when the machine is busy: then for all of them.
      assert.ok(seconds >= 0.99 && (seconds % 1 < 0.3 || seconds % 1 > 0.99), `${email}: ${seconds.toFixed(2)} s`);
    }
    const began = performance.now();
    await logIn(own);
    assert.ok(performance.now() - began < 900, 'a right one does not wait');
  } finally {
    slower = 0;
  }
});

test('many at once: a few are checked at a time', async () => {
  const emails = await Promise.all(Array.from({ length: 9 }, async () => broughtOver(await bcrypt.hash(PASSWORD, 10))));
  most = 0;
  slower = 50;
  try {
    for (const { user } of await Promise.all(emails.map((email) => logIn(email)))) assert.ok(user);
  } finally {
    slower = 0;
  }
  assert.ok(most >= 1 && most <= 3, `${most} at once`);
  for (const hash of await Promise.all(emails.map(hashOf))) assert.match(hash, OWN);
});
