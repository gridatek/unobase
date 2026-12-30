/**
 * Who may sign up (docs/auth/authentication.md): the project's `ub.may_sign_up(email)`, asked for each new account, however
 * it is made. On a real server and PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';

import { allFeatures, type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { anonymous } from 'better-auth/plugins';

import { auth } from '../src/index.ts';
import { Browser } from './browser.ts';
import { aMinuteLater, codeFor, Device, emailsTo } from './device.ts';
import { FakeOidcProvider } from './fake-oidc.ts';
import { freePort } from './known-providers.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

let db: Database;
let provider: FakeOidcProvider;
let server: RunningServer;
let base: string;
/** auth.require-verified-email: true */
let confirmed: RunningServer;

before(async () => {
  db = await startDatabase();
  await db.owner`ALTER TABLE ub.users ADD COLUMN is_anonymous boolean DEFAULT false`;
  provider = new FakeOidcProvider();
  await provider.start();
  const port = await freePort();
  base = `http://localhost:${port}`;
  const env = {
    ...db.env(),
    'auth.email-login.enabled': 'true',
    'auth.email-login.signup': 'true',
  };
  server = await start({
    env: {
      ...env,
      'backend.port': String(port),
      'backend.url': base,
      'auth.providers.oidc.issuer': provider.issuer,
      'auth.providers.oidc.client-id': provider.clientId,
      'auth.providers.oidc.client-secret': provider.clientSecret,
      'auth.providers.oidc.name': 'Test SSO',
    },
    features: allFeatures().map((feature) => (feature.name === 'auth' ? auth({ plugins: [anonymous()] }) : feature)),
  });
  confirmed = await start({ env: { ...env, 'auth.require-verified-email': 'true' } });
});

after(async () => {
  await server?.close();
  await confirmed?.close();
  await provider?.stop();
  await db?.stop();
});

afterEach(() => db.owner.unsafe('DROP FUNCTION IF EXISTS ub.may_sign_up(text)'));

/** The project's rule, as a file of its db/functions has it. */
const rule = (condition: string) =>
  db.owner.unsafe(`CREATE OR REPLACE FUNCTION ub.may_sign_up(email text) RETURNS boolean LANGUAGE sql AS $$ SELECT ${condition} $$`);
const COMPANY = `email LIKE '%@company.com'`;

const device = (on = base) => new Device(on, APP);
const at = (domain: string) => `user-${randomUUID()}@${domain}`;
const exists = async (email: string) => (await db.owner`SELECT 1 FROM ub.users WHERE email = ${email}`).length === 1;
const signUp = (email: string, on = base) => device(on).auth.signUp.email({ email, password: PASSWORD, name: 'Ada' });

test('with a password: refused before anything is made or sent, and told why', async () => {
  await rule(COMPANY);
  const [outside, inside] = [at('example.com'), at('company.com')];
  const { error } = await signUp(outside);
  assert.deepEqual([error?.status, error?.code, error?.message], [403, 'SIGNUP_NOT_ALLOWED', "This address can't sign up here"]);
  assert.equal(await exists(outside), false);
  assert.deepEqual(await emailsTo(db, outside), []);
  assert.equal((await signUp(inside)).error, null);
  assert.equal((await signUp(at('COMPANY.com'))).error, null, 'in lower case, as it is kept');
  // Written by hand: not one that is made up for who has none.
  await rule('email IS NULL');
  assert.equal((await signUp('x@guest.placeholder.invalid')).error?.code, 'SIGNUP_NOT_ALLOWED');
});

test('with a confirmed address asked for: told too, the same whether an account has the address', async () => {
  const on = `http://localhost:${confirmed.port}`;
  const [there, unknown] = [at('example.com'), at('example.com')];
  assert.equal((await signUp(there, on)).error, null);
  await rule(COMPANY);
  const answers = await Promise.all([there, unknown].map(async (email) => (await signUp(email, on)).error));
  assert.deepEqual(answers.map((error) => [error?.status, error?.code]), [[403, 'SIGNUP_NOT_ALLOWED'], [403, 'SIGNUP_NOT_ALLOWED']]);
});

test('with a code by email: no code for who may not, the same answer; who has an account still logs in', async () => {
  const [member, early, outside, inside] = [at('example.com'), at('example.com'), at('example.com'), at('company.com')];
  assert.equal((await signUp(member)).error, null);
  const ask = (email: string) => device().auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });
  await ask(early);
  await rule(COMPANY);
  for (const email of [member, outside, inside]) assert.deepEqual((await ask(email)).data, { success: true });
  assert.deepEqual(await emailsTo(db, outside), []);
  const login = async (email: string) => (await device().auth.signIn.emailOtp({ email, otp: await codeFor(db, email) })).error?.code;
  assert.equal(await login(member), undefined);
  assert.equal(await login(inside), undefined);
  assert.equal(await login(early), 'SIGNUP_NOT_ALLOWED', 'a code sent before the rule');
  assert.equal(await exists(early), false);
  await aMinuteLater(db);
});

test("with a login provider: back to the app's login page with the reason; who has an account still logs in", async () => {
  const person = (email: string) => ({ sub: randomUUID(), email, email_verified: true, name: 'Ada' });
  const login = async (user: ReturnType<typeof person>) => new URL(await new Browser(base, base, APP).loginWith(provider, user, '/projects'));
  const [member, outside, inside] = [person(at('example.com')), person(at('example.com')), person(at('company.com'))];
  assert.equal((await login(member)).pathname, '/projects');
  await rule(COMPANY);
  const refused = await login(outside);
  assert.deepEqual([refused.pathname, refused.searchParams.get('error')], ['/login', 'SIGNUP_NOT_ALLOWED']);
  assert.equal(await exists(outside.email), false);
  assert.equal((await login(inside)).pathname, '/projects');
  assert.equal((await login(member)).pathname, '/projects');
});

test('a guest has no address: null, for the rule to say', async () => {
  const guest = async () => (await device().post('/api/auth/sign-in/anonymous')).status;
  await rule(COMPANY);
  assert.equal(await guest(), 403);
  await rule(`email IS NULL OR ${COMPANY}`);
  assert.equal(await guest(), 200);
});

test('an admin makes an account for anyone', async () => {
  const email = at('company.com');
  const admin = device();
  await admin.auth.signUp.email({ email, password: PASSWORD, name: 'Ada' });
  await db.owner`SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = ${email}`;
  await rule(COMPANY);
  assert.equal((await admin.auth.admin.createUser({ email: at('example.com'), password: PASSWORD, name: 'Grace' })).error, null);
});

test('by invitation; and a rule that answers null, or fails, lets nobody in', async () => {
  const [invited, other] = [at('example.com'), at('example.com')];
  await db.owner.unsafe(`
    CREATE TABLE public.invitations (email text PRIMARY KEY);
    ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION ub.may_sign_up(email text) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = ''
    AS $$ SELECT EXISTS (SELECT 1 FROM public.invitations i WHERE i.email = may_sign_up.email) $$`);
  await db.owner`INSERT INTO public.invitations VALUES (${invited})`;
  assert.equal((await signUp(other)).error?.code, 'SIGNUP_NOT_ALLOWED');
  assert.equal((await signUp(invited)).error, null);
  await rule('NULL::boolean');
  assert.equal((await signUp(at('example.com'))).error?.code, 'SIGNUP_NOT_ALLOWED');
  await rule('1 / length(substr(email, 1, 0)) = 1');
  const failed = at('example.com');
  assert.ok((await signUp(failed)).error);
  assert.equal(await exists(failed), false);
});
