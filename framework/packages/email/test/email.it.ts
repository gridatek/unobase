/**
 * Email (docs/features/email.md): ub.send_email() and ub.send_email_to_user() in SQL enqueue send_email jobs, which the worker sends
 * over SMTP to a real Mailpit (the same image as Docker Compose). On PostgreSQL migrated by Flyway with the demo's
 * db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';

import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';

import { auth } from '@unobase/auth';
import { email } from '@unobase/email';
import { jobs } from '@unobase/jobs';
import { APP_PASSWORD, APP_USER, type Database, start, startDatabase } from '@unobase/testing';

import { type Db, dbFor } from '../../core/src/db.ts';
import { createMailer, SEND_EMAIL, sendEmailHandler } from '../../email/src/mailer.ts';
import { JobWorker } from '../../jobs/src/worker.ts';

let database: Database;
let db: Db;
let mailpit: StartedTestContainer;
let mailpitUrl: string;
const workers: JobWorker[] = [];

const FROM = 'Unobase Test <no-reply@example.com>';

before(async () => {
  [database, mailpit] = await Promise.all([
    startDatabase(),
    new GenericContainer('axllent/mailpit:v1.35.1')
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forHttp('/livez', 8025).forStatusCode(200))
      .start(),
  ]);
  db = dbFor(database.app);
  mailpitUrl = `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}`;
});

after(async () => {
  await database?.stop();
  await mailpit?.stop();
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.stop()));
});

const smtp = (port: number): Parameters<typeof createMailer>[0] => ({
  from: FROM,
  smtp: { host: mailpit.getHost(), port, username: '', password: '', security: 'none' },
});

/** A worker that sends emails, like the backend's (server.ts). */
async function startWorker(
  email = smtp(mailpit.getMappedPort(1025)),
  log?: (line: string) => unknown,
): Promise<JobWorker> {
  const worker = new JobWorker(db, database.pool(APP_USER, APP_PASSWORD, 1), { concurrency: 2, timeoutSeconds: 60, retentionDays: 7, pollMs: 100, scheduleMs: 100 });
  worker.handle(SEND_EMAIL, sendEmailHandler(createMailer(email, log)));
  workers.push(worker);
  await worker.start();
  return worker;
}

interface Received {
  ID: string;
  Subject: string;
  From: { Name: string; Address: string };
  To: { Address: string }[];
}

/** The emails Mailpit caught for an address, waiting for them to arrive. */
async function inbox(address: string, count = 1): Promise<(Received & { Text: string; HTML: string })[]> {
  const end = Date.now() + 10_000;
  for (;;) {
    const search = await fetch(`${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
    const { messages } = (await search.json()) as { messages: Received[] };
    if (messages.length >= count) {
      return Promise.all(
        messages.map(async (m) => {
          const message = (await (await fetch(`${mailpitUrl}/api/v1/message/${m.ID}`)).json()) as {
            Text: string;
            HTML: string;
          };
          return { ...m, Text: message.Text, HTML: message.HTML };
        }),
      );
    }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${count} email(s) to ${address}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const address = () => `user-${randomUUID()}@example.com`;

async function newUser(): Promise<{ id: string; email: string }> {
  const user = { id: randomUUID(), email: address() };
  await database.owner`INSERT INTO ub.users (id, name, email, email_verified) VALUES (${user.id}, '', ${user.email}, false)`;
  return user;
}

test('ub.send_email: text and HTML, from email.from, sent after the transaction commits', async () => {
  await startWorker();
  const to = address();
  await db.asSystem((sql) => sql`SELECT ub.send_email(${to}, 'Hello', 'Hi there', '<p>Hi <b>there</b></p>')`);

  const [mail] = await inbox(to);
  assert.equal(mail!.Subject, 'Hello');
  assert.deepEqual(mail!.From, { Name: 'Unobase Test', Address: 'no-reply@example.com' });
  assert.equal(mail!.Text.trim(), 'Hi there');
  assert.equal(mail!.HTML.trim(), '<p>Hi <b>there</b></p>');
});

test("without email(), the backend's log says that the accounts' emails wait", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => void lines.push(line));
  for (const features of [[auth()], [auth(), jobs(), email()]]) {
    await (await start({ env: database.env(), features })).close();
  }
  const said = lines.filter((line) => line.includes('no email() feature'));
  assert.equal(said.length, 1, lines.join('\n'));
  assert.match(said[0]!, /a forgotten password.* wait until .*docs\/features\/email\.md/);
});

test('built-in emails with a template render in the worker, including SQL-only notifications and the SQL hook fallback', async (t) => {
  const server = await start({
    env: {
      ...database.env(),
      'email.from': FROM,
      'email.smtp.host': mailpit.getHost(),
      'email.smtp.port': String(mailpit.getMappedPort(1025)),
      'email.smtp.security': 'none',
      'email.built-in.ub-verification.subject': 'Welcome',
      'email.built-in.ub-verification.text': '{{to}}',
      'email.built-in.ub-verification.html': '<a href="{{ link }}">Verify</a>',
      'email.built-in.ub-password-reset.subject': 'Reset',
      'email.built-in.ub-password-reset.text': '{{ link }}',
      'email.built-in.ub-email-login.subject': 'Sign in',
      'email.built-in.ub-email-login.text': '{{ code }} or {{ link }}',
      'email.built-in.ub-passkey-added.subject': 'New passkey',
      'email.built-in.ub-passkey-added.text': '{{ passkeyName }}',
      'email.built-in.ub-provider-linked.subject': 'New login provider',
      'email.built-in.ub-provider-linked.text': '{{ providerName }}',
      'email.built-in.ub-two-factor-enabled.subject': 'Enabled',
      'email.built-in.ub-two-factor-enabled.text': '{{ link }}',
      'email.built-in.ub-two-factor-disabled.subject': 'Disabled',
      'email.built-in.ub-two-factor-disabled.text': '{{ link }}',
      'email.built-in.ub-recovery-code-used.subject': 'Recovery',
      'email.built-in.ub-recovery-code-used.text': '{{ codesLeft }} left',
      'email.built-in.ub-account-exists.subject': 'Exists',
      'email.built-in.ub-account-exists.text': '{{ link }}',
      'email.built-in.ub-password-changed.subject': 'Changed',
      'email.built-in.ub-password-changed.text': '{{ link }}',
      'email.built-in.ub-email-change.subject': 'New address',
      'email.built-in.ub-email-change.text': '{{ to }} to {{ newEmail }}',
      'email.built-in.ub-account-deleted.subject': 'Deleted',
      'email.built-in.ub-account-deleted.text': '{{ link }}',
    },
    features: [auth(), jobs(), email()],
  });
  t.after(() => server.close());
  const post = (path: string, body: object) =>
    fetch(`http://localhost:${server.port}/api/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const signup = await post('sign-up/email', { email: address(), password: 'correct-horse-battery', name: '' });
  assert.equal(signup.status, 200);
  const { user } = (await signup.json()) as { user: { id: string; email: string } };
  const link = 'https://example.com/account';
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.send_password_reset_email(${user.id}, ${user.email}, ${link}, NULL)`;
    await sql`SELECT ub.send_email_login_email(${user.email}, ${link}, '001234', NULL, NULL)`;
    await sql`SELECT ub.send_passkey_added_email(${user.email}, ${link}, 'My phone')`;
    await sql`SELECT ub.send_provider_linked_email(${user.email}, ${link}, 'GitHub')`;
    await sql`SELECT ub.send_two_factor_enabled_email(${user.email}, ${link})`;
    await sql`SELECT ub.send_two_factor_disabled_email(${user.email}, ${link})`;
    await sql`SELECT ub.send_recovery_code_used_email(${user.email}, ${link}, 0)`;
    await sql`SELECT ub.send_account_exists_email(${user.email}, ${link}, NULL)`;
    await sql`SELECT ub.send_password_changed_email(${user.email}, ${link})`;
    await sql`SELECT ub.send_email_change_email(${user.email}, ${link}, 'ada@new.example', NULL)`;
    await sql`SELECT ub.send_account_deleted_email(${user.email}, ${link})`;
    await sql`SELECT ub.send_email(${user.email}, 'Export', 'Ready')`;
  });
  const messages = await inbox(user.email, 13);
  assert.deepEqual(Object.fromEntries(messages.map((m) => [m.Subject, m.Text.trim()])), {
    Welcome: user.email,
    Reset: link,
    'Sign in': `001234 or ${link}`,
    'New passkey': 'My phone',
    'New login provider': 'GitHub',
    Enabled: link,
    Disabled: link,
    Recovery: '0 left',
    Exists: link,
    Changed: link,
    'New address': `${user.email} to ada@new.example`,
    Deleted: link,
    Export: 'Ready',
  });
  const html = messages.find((m) => m.Subject === 'Welcome')!.HTML.trim();
  const match = /^<a href="(http:\/\/localhost:10100\/api\/auth\/verify-email\?token=[^"]+)">Verify<\/a>$/.exec(html);
  assert.ok(match);
  assert.equal(new URL(match[1]!.replaceAll('&amp;', '&')).searchParams.get('callbackURL'), 'http://localhost:10100/');

  await database.owner`
    CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb) RETURNS TABLE(subject text, body text, html text)
    LANGUAGE sql AS $$ SELECT 'SQL verification', link, NULL::text WHERE kind = 'verification' $$`;
  t.after(() => database.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)'));
  const other = address();
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.send_verification_email(${user.id}, ${other}, ${link}, NULL)`;
    await sql`SELECT ub.send_password_reset_email(${user.id}, ${other}, ${link}, NULL)`;
  });
  assert.deepEqual((await inbox(other, 2)).map((m) => m.Subject).sort(), ['Reset', 'SQL verification']);
});

/** One template per email, and a file of texts per locale (translations/), as unobase backend-config gives them. */
/** A translation file with the texts of built-in emails, where unobase.yaml has their templates. */
const builtIn = (emails: object) => ({ email: { 'built-in': emails } });
const TRANSLATED = {
  'default-locale': 'en',
  translations: JSON.stringify({
    en: builtIn({
      'ub-verification': { subject: 'Confirm your address', intro: 'Is {{ to }} yours?', button: 'Yes' },
      'ub-email-login': { subject: 'Your code', code: 'Your code: {{ code }}' },
      'ub-account-deleted': { subject: 'Goodbye', intro: 'Your account is deleted' },
    }),
    fr: builtIn({
      'ub-verification': { subject: 'Confirmez votre adresse', intro: "L'adresse {{ to }} est <la vôtre> ?", button: 'Oui' },
      'ub-email-login': { subject: 'Votre code', code: 'Votre code : {{ code }}' },
      'ub-account-deleted': { subject: 'Au revoir', intro: 'Votre compte est supprimé' },
    }),
    // Only what differs from fr.
    'fr-CA': builtIn({ 'ub-verification': { button: 'Oui, certain' } }),
  }),
  'email.built-in.ub-verification.subject': '{{ t.subject }}',
  'email.built-in.ub-verification.text': '{{ t.intro }} {{ t.button }}: {{ link }}',
  'email.built-in.ub-verification.html': '<p lang="{{ locale }}">{{ t.intro }}</p><a href="{{ link }}">{{ t.button }}</a>',
  'email.built-in.ub-email-login.subject': '{{ t.subject }}',
  'email.built-in.ub-email-login.text': '{{ t.code }}',
  'email.built-in.ub-account-deleted.subject': '{{ t.subject }}',
  'email.built-in.ub-account-deleted.text': '{{ t.intro }}',
};

test("an authentication email is in the user's locale: one template, a file of texts per locale", async (t) => {
  const server = await start({
    env: {
      ...database.env(),
      'email.from': FROM,
      'email.smtp.host': mailpit.getHost(),
      'email.smtp.port': String(mailpit.getMappedPort(1025)),
      'email.smtp.security': 'none',
      'auth.email-login.enabled': 'true',
      'auth.email-login.signup': 'true',
      ...TRANSLATED,
    },
    features: [auth(), jobs(), email()],
  });
  t.after(() => server.close());
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    fetch(`http://localhost:${server.port}/api/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:10100', ...headers },
      body: JSON.stringify(body),
    });
  const password = 'correct-horse-battery';
  const signUp = async (locale?: unknown, headers: Record<string, string> = {}) => {
    const to = address();
    const response = await post('sign-up/email', { email: to, password, name: '', ...(locale !== undefined && { locale }) }, headers);
    const cookie = response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
    return { to, cookie, status: response.status, body: (await response.json()) as { user: { locale: string | null } } };
  };
  const french = { 'Accept-Language': 'de, fr-FR;q=0.8, en;q=0.5' };

  for (const [locale, saved, lang, subject, button] of [
    ['fr', 'fr', 'fr', 'Confirmez votre adresse', 'Oui'],
    ['fr-ca', 'fr-CA', 'fr-CA', 'Confirmez votre adresse', 'Oui, certain'],
    ['fr-BE', 'fr-BE', 'fr', 'Confirmez votre adresse', 'Oui'],
    ['de', 'de', 'en', 'Confirm your address', 'Yes'],
    // The app didn't say: the default, whatever the browser asks for.
    [undefined, null, 'en', 'Confirm your address', 'Yes'],
  ] as const) {
    const { to, body } = await signUp(locale, french);
    assert.equal(body.user.locale, saved);
    const [mail] = await inbox(to);
    assert.equal(mail!.Subject, subject, locale);
    const intro = lang === 'en' ? `Is ${to} yours?` : `L'adresse ${to} est <la vôtre> ?`;
    assert.match(mail!.Text, new RegExp(`^${RegExp.escape(`${intro} ${button}: http`)}`));
    const inHtml = intro.replace("'", '&#39;').replace('<', '&lt;').replace('>', '&gt;');
    assert.match(mail!.HTML, new RegExp(`^${RegExp.escape(`<p lang="${lang}">${inHtml}</p>`)}<a href="http[^"]+">${button}</a>`));
  }

  // Not a locale: refused, never saved.
  for (const locale of ['', 'fr_FR', 'français', 12]) assert.equal((await signUp(locale)).status, 400, String(locale));

  // Changed later: an email to a new address, and the one after the account is gone.
  const { to, cookie } = await signUp();
  await inbox(to);
  assert.equal((await post('update-user', { locale: 'fr' }, { Cookie: cookie })).status, 200);
  const next = address();
  assert.equal((await post('change-email', { newEmail: next }, { Cookie: cookie })).status, 200);
  assert.deepEqual((await inbox(next)).map((mail) => mail.Subject), ['Confirmez votre adresse']);
  assert.equal((await post('delete-user', { password }, { Cookie: cookie })).status, 200);
  const last = (await inbox(next, 2)).find((mail) => mail.Subject !== 'Confirmez votre adresse')!;
  assert.deepEqual([last.Subject, last.Text.trim()], ['Au revoir', 'Votre compte est supprimé']);

  // A login code: without an account, in the browser's first translated language; with one, as its other emails.
  const code = (email: string, headers = french) => post('email-otp/send-verification-otp', { email, type: 'sign-in' }, headers);
  const visitor = address();
  await code(visitor);
  const [first] = await inbox(visitor);
  assert.equal(first!.Subject, 'Votre code');
  const otp = /^Votre code : (\d{6})/.exec(first!.Text)![1]!;
  const login = await post('sign-in/email-otp', { email: visitor, otp, locale: 'fr' });
  assert.equal(((await login.json()) as { user: { locale: string } }).user.locale, 'fr');
  // A weight is from 0 to 1: a language with another one isn't asked for.
  for (const weight of ['2', 'Infinity', '0x1', '1e0', '']) {
    const other = address();
    await code(other, { 'Accept-Language': `en;q=${weight}, fr;q=0.1` });
    assert.equal((await inbox(other))[0]!.Subject, 'Votre code', weight);
  }
  const { to: known } = await signUp();
  await code(known);
  assert.deepEqual((await inbox(known, 2)).map((mail) => mail.Subject).sort(), ['Confirm your address', 'Your code']);
});

test("a template changes only what it has, and only the backend's own emails: a job of a request stays as written", async (t) => {
  const server = await start({
    env: {
      ...database.env(),
      'email.from': FROM,
      'email.smtp.host': mailpit.getHost(),
      'email.smtp.port': String(mailpit.getMappedPort(1025)),
      'email.smtp.security': 'none',
      'email.built-in.ub-passkey-added.html': '<a href="{{ link }}">{{passkeyName}}</a>',
      'email.built-in.ub-two-factor-enabled.subject': 'Hello',
    },
    features: [auth(), jobs(), email()],
  });
  t.after(() => server.close());
  const { id } = await newUser();
  const to = address();
  const link = 'https://example.com/account?a=1&b=2';
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.send_passkey_added_email(${to}, ${link}, '<Phone "A"> & {{to}}')`;
    await sql`SELECT ub.send_two_factor_enabled_email(${to}, ${link})`;
    await sql`SELECT ub.send_two_factor_disabled_email(${to}, ${link})`;
  });
  for (const [who, subject] of [[id, 'By a user'], [null, 'By a visitor']] as const) {
    const byHand = { to, subject, text: 'As written', auth: { kind: 'two_factor_enabled', link } };
    await db.asUser(who, (sql) => sql`SELECT ub.enqueue_job('send_email', ${sql.json(byHand)})`);
  }
  const [passkey, enabled, ...others] = (await queued(to)).map(({ payload }) => payload);
  const expected = [passkey!, { ...enabled!, subject: 'Hello' }, ...others].map(({ subject, text }) => [subject, text.trim()]);
  const received = await inbox(to, 5);
  const words = received.map((mail) => [mail.Subject, mail.Text.replaceAll('\r\n', '\n').trim()]);
  assert.deepEqual(words.sort(), expected.sort());
  assert.equal(
    received.find((mail) => mail.Subject === passkey!.subject)!.HTML.trim(),
    '<a href="https://example.com/account?a=1&amp;b=2">&lt;Phone &quot;A&quot;&gt; &amp; {{to}}</a>',
  );
});

/** The builder's own emails, in two languages, and the one that a dashboard uses in place of Unobase's. */
const OWN = {
  'default-locale': 'en',
  translations: JSON.stringify({
    en: {
      email: {
        // One name, two emails: each has its texts.
        'built-in': { 'ub-email-login': { subject: 'Your code' } },
        custom: {
          'new-order': { subject: 'Order {{ order }}', see: 'See order {{ order }} of {{ customer }}' },
          late: { subject: 'Your order is late', body: 'Order {{ order }} is late' },
          'email-login': { subject: 'Ours' },
          'admin-login': { subject: 'Dashboard login' },
        },
      },
    },
    fr: {
      email: {
        'built-in': { 'ub-email-login': { subject: 'Votre code' } },
        custom: {
          'new-order': { subject: 'Commande {{ order }}', see: 'Voir la commande {{ order }} de {{ customer }}' },
          // More values than in English.
          late: { subject: '{{ customer }}, votre commande', body: 'La commande {{ order }} arrive dans {{ days }} jours' },
          'email-login': { subject: 'Le nôtre' },
          'admin-login': { subject: 'Connexion au tableau de bord' },
        },
      },
    },
  }),
  'email.custom.new-order.subject': '{{ t.subject }}',
  'email.custom.new-order.app': 'dashboard',
  'email.custom.new-order.text': '{{ t.see }}: {{ appUrl }}/orders/{{ order }}',
  'email.custom.new-order.html': '<p lang="{{ locale }}">{{ t.see }}</p>',
  'email.custom.late.subject': '{{ t.subject }}',
  'email.custom.late.text': '{{ t.body }}',
  'email.custom.hello.subject': 'Hello {{ name }}',
  'email.custom.hello.text': 'Hello {{ name }}, at {{ to }}: {{ appUrl }}/hello',
  // The name of one of Unobase's: another email.
  'email.custom.email-login.subject': '{{ t.subject }}',
  'email.custom.email-login.text': 'For {{ name }}',
  'email.custom.admin-login.overrides': 'ub-email-login',
  'email.custom.admin-login.subject': '{{ t.subject }}',
  'email.custom.admin-login.text': '{{ code }} for {{ to }}, at {{ appUrl }}: {{ link }}',
  'email.built-in.ub-email-login.subject': '{{ t.subject }}',
  'email.built-in.ub-email-login.text': 'Login code: {{ code }}',
  'email.built-in.ub-email-login.html': '<a href="{{ appUrl }}">{{ code }}</a>',
  'email.built-in.ub-passkey-added.text': '{{ passkeyName }}: {{ appUrl }}/account',
  'frontends.dashboard.url': 'https://admin.example.com',
  'frontends.dashboard.emails.ub-email-login': 'admin-login',
};
/** The main app's address, in the tests' database settings. */
const MAIN = 'http://localhost:10100';
const withOwnEmails = () =>
  start({
    env: {
      ...database.env(),
      'email.from': FROM,
      'email.smtp.host': mailpit.getHost(),
      'email.smtp.port': String(mailpit.getMappedPort(1025)),
      'email.smtp.security': 'none',
      ...OWN,
    },
    features: [auth(), jobs(), email()],
  });

test("ub.send_template and ub.sendTemplate: the builder's own email, by its name, its values and its locale", async (t) => {
  const server = await withOwnEmails();
  t.after(() => server.close());
  const [sql, node, french] = [address(), address(), address()];
  const order = { order: 1042, customer: '<Ada>' };
  await db.asSystem((tx) => tx`SELECT ub.send_template(${sql}, 'new-order', ${tx.json(order)})`);
  await server.db.asSystem(async () => {
    assert.equal(typeof (await server.sendTemplate(node, 'new-order', order)), 'number');
    await server.sendTemplate(french, 'new-order', order, 'fr-CA');
  });
  for (const to of [sql, node]) {
    const [mail] = await inbox(to);
    assert.deepEqual(
      [mail!.Subject, mail!.Text.trim(), mail!.HTML.trim()],
      ['Order 1042', 'See order 1042 of <Ada>: https://admin.example.com/orders/1042', '<p lang="en">See order 1042 of &lt;Ada&gt;</p>'],
    );
  }
  const [mail] = await inbox(french);
  assert.deepEqual([mail!.Subject, mail!.HTML.trim()], ['Commande 1042', '<p lang="fr">Voir la commande 1042 de &lt;Ada&gt;</p>']);

  // To a user, in their locale, from a request too: the job runs as whoever asks.
  const user = await newUser();
  await database.owner`UPDATE ub.users SET locale = 'fr' WHERE id = ${user.id}`;
  await db.asUser((await newUser()).id, (tx) => tx`SELECT ub.send_template_to_user(${user.id}, 'new-order', ${tx.json(order)})`);
  await server.db.asSystem(async () => {
    // Unobase gives the app's address, as the recipient's: never the sender's.
    await server.sendTemplateToUser(user.id, 'hello', { name: 'Ada', appUrl: 'https://elsewhere.example.com' });
    await server.sendTemplateToUser(user.id, 'late', { order: 7, days: 2, customer: 'Ada' });
    await server.sendTemplateToUser(user.id, 'email-login', { name: 'Ada' });
  });
  const received = await inbox(user.email, 4);
  assert.deepEqual(received.map((one) => one.Subject).sort(), ['Ada, votre commande', 'Commande 1042', 'Hello Ada', 'Le nôtre']);
  assert.equal(received.find((one) => one.Subject === 'Hello Ada')!.Text.trim(), `Hello Ada, at ${user.email}: ${MAIN}/hello`);
  // An address made up at signup: nobody reads it.
  const guest = randomUUID();
  await database.owner`INSERT INTO ub.users (id, name, email, email_verified) VALUES (${guest}, '', ${`${guest}@guest.placeholder.invalid`}, false)`;
  assert.equal(await server.db.asSystem(() => server.sendTemplateToUser(guest, 'hello', { name: 'Guest' })), null);
});

test('SQL template values keep every digit of a bigint and a decimal through delivery', async (t) => {
  const server = await withOwnEmails();
  t.after(() => server.close());
  const to = address();
  const reader = await newUser();
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.send_template(${to}, 'new-order', jsonb_build_object('order', 9007199254740993::bigint, 'customer', 'Ada'))`;
    await sql`SELECT ub.send_template_to_user(${reader.id}, 'hello', jsonb_build_object('name', 123456789012345.678901::numeric))`;
  });
  const [order] = await inbox(to);
  assert.equal(order!.Subject, 'Order 9007199254740993');
  assert.equal(order!.Text.trim(), 'See order 9007199254740993 of Ada: https://admin.example.com/orders/9007199254740993');
  assert.equal((await inbox(reader.email))[0]!.Subject, 'Hello 123456789012345.678901');
});

test('a wrong name or value: the same rule in Node, at once, and in SQL, by the job, whoever reads the email', async (t) => {
  const server = await withOwnEmails();
  t.after(() => server.close());
  const to = address();
  // English, the default: what only the French text needs is asked for too, as the sender doesn't know who reads which.
  const reader = await newUser();
  for (const [template, values, problem] of [
    ['new-ordr', {}, 'no "new-ordr" in email.custom (new-order, late, hello, email-login)'],
    ['ub-verification', {}, 'no "ub-verification" in email.custom (new-order, late, hello, email-login)'],
    // An override is Unobase's to send, whatever its values.
    ['admin-login', { code: '001234', link: 'https://example.com' }, '"admin-login" overrides ub-email-login: Unobase sends it, when a user asks from an app that uses it'],
    ['new-order', { order: 1 }, 'new-order needs "customer", a text or a number'],
    ['new-order', { order: null, customer: 'Ada' }, 'new-order needs "order", a text or a number'],
    ['new-order', { order: true, customer: 'Ada' }, 'new-order needs "order", a text or a number'],
    ['late', { order: 1, customer: 'Ada' }, 'late needs "days", a text or a number'],
    ['late', { order: 1, days: 2, customer: 'Ada\nBcc: eve@example.com' }, 'late needs "customer" on one line: it is in the subject'],
  ] as [string, Record<string, string | number>, string][]) {
    const said = (name: string) => ({ message: `ub.${name}(): ${problem} (https://github.com/gridatek/unobase/blob/main/docs/features/email.md)` });
    await assert.rejects(server.db.asSystem(() => server.sendTemplate(to, template, values)), said('sendTemplate'));
    await assert.rejects(server.db.asSystem(() => server.sendTemplateToUser(reader.id, template, values)), said('sendTemplateToUser'));
    // SQL doesn't know the templates: the job says it, and tries again, as another backend may have it.
    const [job] = await db.asSystem((tx) => tx<{ id: string }[]>`SELECT ub.send_template_to_user(${reader.id}, ${template}, ${tx.json(values)}) AS id`);
    assert.equal(await failure(job!.id), problem);
  }
  // The subject as it is sent: known once it is written, whoever asked for it.
  const asked = await server.db.asSystem(() => server.sendTemplateToUser(reader.id, 'hello', { name: 'a'.repeat(993) }));
  assert.equal(await failure(String(asked)), 'hello: its subject must have 1 to 998 characters');
  await assert.rejects(server.db.asSystem(() => server.sendTemplateToUser(randomUUID(), 'hello', { name: 'Ada' })), /No such user/);
  await assert.rejects(server.db.asSystem(() => server.sendTemplate('not an address', 'hello', { name: 'Ada' })), /Invalid email address/);
  assert.equal((await queued(to)).length, 0);
});

test('an app that names an email of the builder\'s: its users get that one, as it is written; {{ appUrl }} is the app that asked, or the main one', async (t) => {
  const server = await withOwnEmails();
  t.after(() => server.close());
  const ask = (to: string, app: string | null) =>
    db.asSystem((tx) => tx`SELECT ub.send_email_login_email(${to}, 'https://example.com', '001234', NULL, ${app})`);
  const user = await newUser();
  await database.owner`UPDATE ub.users SET locale = 'fr' WHERE id = ${user.id}`;
  // No HTML of its own: none, not the built-in email's.
  const dashboard = (to: string) => ['', `001234 for ${to}, at https://admin.example.com: https://example.com`];
  const builtIn = () => [`<a href="${MAIN}">001234</a>`, 'Login code: 001234'];
  for (const [to, app, subject, rest] of [
    [address(), 'dashboard', 'Dashboard login', dashboard],
    [user.email, 'dashboard', 'Connexion au tableau de bord', dashboard],
    [address(), 'web', 'Your code', builtIn],
    [address(), null, 'Your code', builtIn],
  ] as const) {
    await ask(to, app);
    const [mail] = await inbox(to);
    assert.deepEqual([mail!.Subject, mail!.HTML.trim(), mail!.Text.trim()], [subject, ...rest(to)]);
  }
  // A notice is every app's.
  const to = address();
  await db.asSystem((tx) => tx`SELECT ub.send_passkey_added_email(${to}, 'https://example.com', 'My phone')`);
  assert.equal((await inbox(to))[0]!.Text.trim(), `My phone: ${MAIN}/account`);
});

const queued = async (to: string) =>
  (await database.owner`SELECT id, payload FROM ub.jobs WHERE payload ->> 'to' = ${to} ORDER BY id`) as unknown as {
    id: string;
    payload: { subject: string; text: string; validUntil?: string };
  }[];

test("ub.auth_email gets what the templates do: the address, the code, the passkey's and the provider's names, the codes left, the new address, the locale, the app that asked", async (t) => {
  await database.owner`
    CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb) RETURNS TABLE(subject text, body text, html text)
    LANGUAGE sql AS $$ SELECT kind, CAST(details AS text), NULL::text $$`;
  t.after(() => database.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)'));
  const to = address();
  const user = await newUser();
  await database.owner`UPDATE ub.users SET locale = 'fr' WHERE id = ${user.id}`;
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.send_email_login_email(${to}, 'https://example.com', '001234', NULL, 'dashboard')`;
    await sql`SELECT ub.send_passkey_added_email(${to}, 'https://example.com', 'My phone')`;
    await sql`SELECT ub.send_provider_linked_email(${to}, 'https://example.com', 'GitHub')`;
    await sql`SELECT ub.send_recovery_code_used_email(${to}, 'https://example.com', 3)`;
    await sql`SELECT ub.send_email_change_email(${to}, 'https://example.com', 'ada@new.example', NULL)`;
    await sql`SELECT ub.send_account_deleted_email(${to}, 'https://example.com')`;
    await sql`SELECT ub.send_password_changed_email(${user.email}, 'https://example.com')`;
  });
  assert.equal(JSON.parse((await queued(user.email))[0]!.payload.text).locale, 'fr');
  assert.deepEqual(Object.fromEntries((await queued(to)).map(({ payload }) => [payload.subject, JSON.parse(payload.text)])), {
    email_login: { to, code: '001234', locale: null, app: 'dashboard' },
    passkey_added: { to, passkeyName: 'My phone', locale: null },
    provider_linked: { to, providerName: 'GitHub', locale: null },
    recovery_code_used: { to, codesLeft: 3, locale: null },
    email_change: { to, newEmail: 'ada@new.example', locale: null, app: null },
    account_deleted: { to, locale: null },
  });
});

test("a mistake in ub.auth_email doesn't stop the email: the default text is sent", async () => {
  for (const [mistake, body] of Object.entries({
    'no body': "BEGIN RETURN QUERY SELECT 'Hello', NULL::text, NULL::text; END",
    'a subject on two lines': "BEGIN RETURN QUERY SELECT E'Hello\nBcc: other@example.com', 'Text', NULL::text; END",
    'an error': "BEGIN RAISE EXCEPTION 'no such translation'; END",
  })) {
    await database.owner.unsafe(`
      CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb) RETURNS TABLE(subject text, body text, html text)
      LANGUAGE plpgsql AS $$ ${body} $$`);
    const to = address();
    try {
      await db.asSystem((sql) => sql`SELECT ub.send_password_changed_email(${to}, 'https://example.com')`);
    } finally {
      await database.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)');
    }
    assert.deepEqual((await queued(to)).map(({ payload }) => payload.subject), ['Your password was changed'], mistake);
  }
});

test("the accounts' emails are urgent, in the project's words too; the app's own are not", async () => {
  const to = address();
  const send = () => db.asSystem((sql) => sql`SELECT ub.send_email_login_email(${to}, 'https://example.com', '001234', NULL, NULL)`);
  await db.asSystem((sql) => sql`SELECT ub.send_email(${to}, 'Our news', 'Text')`);
  await send();
  await database.owner`
    CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb) RETURNS TABLE(subject text, body text, html text)
    LANGUAGE sql AS $$ SELECT 'My words', 'Text', NULL::text $$`;
  try {
    await send();
  } finally {
    await database.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)');
  }
  const rows = await database.owner`SELECT payload ->> 'subject' AS subject, urgent FROM ub.jobs WHERE payload ->> 'to' = ${to} ORDER BY id`;
  assert.deepEqual(rows.map((r) => [r.subject, r.urgent]), [['Our news', false], ['Your login code', true], ['My words', true]]);
});

test("an email whose link or code no longer works isn't sent, nor tried again", async () => {
  const user = { id: randomUUID(), email: address() };
  const link = 'https://example.com';
  const send = () =>
    db.asSystem(async (sql) => {
      await sql`SELECT ub.send_email_login_email(${user.email}, ${link}, '001234', NULL, NULL)`;
      await sql`SELECT ub.send_password_reset_email(${user.id}, ${user.email}, ${link}, NULL)`;
      await sql`SELECT ub.send_verification_email(${user.id}, ${user.email}, ${link}, NULL)`;
      await sql`SELECT ub.send_email_change_email(${user.email}, ${link}, 'ada@new.example', NULL)`;
      await sql`SELECT ub.send_password_changed_email(${user.email}, ${link})`;
    });
  await send();
  const minutes = ({ payload: { validUntil } }: { payload: { validUntil?: string } }) =>
    validUntil && Math.round((Date.parse(validUntil) - Date.now()) / 60_000);
  assert.deepEqual((await queued(user.email)).map(minutes), [15, 60, 24 * 60, 24 * 60, undefined]);

  // Queued two days ago, by a backend whose mail server or worker was away.
  await database.owner`
    UPDATE ub.jobs SET payload = payload || jsonb_build_object('validUntil', now() - interval '1 second')
    WHERE payload ->> 'to' = ${user.email} AND payload ? 'validUntil'`;
  // The project's words end as the default's do.
  await database.owner`
    CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb) RETURNS TABLE(subject text, body text, html text)
    LANGUAGE sql AS $$ SELECT 'My words', 'Text', NULL::text $$`;
  try {
    await send();
  } finally {
    await database.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)');
  }
  assert.deepEqual((await queued(user.email)).slice(5).map(minutes), [15, 60, 24 * 60, 24 * 60, undefined]);

  await startWorker();
  const received = await inbox(user.email, 6);
  assert.deepEqual(received.map((mail) => mail.Subject).sort(), [...Array(5).fill('My words'), 'Your password was changed']);
  for (const { id } of (await queued(user.email)).slice(0, 4)) {
    assert.equal(await failure(id), 'Not sent: its link or code no longer works');
    const [job] = await database.owner`SELECT status, attempts FROM ub.jobs WHERE id = ${id}`;
    assert.deepEqual({ ...job }, { status: 'failed', attempts: 1 });
  }
});

test('nothing is sent when the transaction rolls back', async () => {
  const to = address();
  await assert.rejects(
    db.asSystem(async (sql) => {
      await sql`SELECT ub.send_email(${to}, 'Never', 'Never sent')`;
      throw new Error('roll back');
    }),
    /roll back/,
  );
  const [{ count }] =
    await database.owner`SELECT count(*)::int AS count FROM ub.jobs WHERE payload ->> 'to' = ${to}`;
  assert.equal(count, 0);
});

test('ub.send_email_to_user: by user id, from a request (the job runs as the user)', async () => {
  await startWorker();
  const user = await newUser();
  await db.asUser(user.id, (sql) => sql`SELECT ub.send_email_to_user(${user.id}, 'For you', 'Personal')`);
  const [mail] = await inbox(user.email);
  assert.equal(mail!.Subject, 'For you');
  const [job] = await database.owner`SELECT run_as, user_id FROM ub.jobs WHERE payload ->> 'to' = ${user.email}`;
  assert.deepEqual({ ...job }, { run_as: 'user', user_id: user.id });
});

test('the demo emails a project to its owner when it is created', async () => {
  await startWorker();
  const user = await newUser();
  await db.asUser(user.id, (sql) => sql`SELECT * FROM fn.create_project('Mailed')`);
  const [mail] = await inbox(user.email);
  assert.equal(mail!.Subject, 'Your project "Mailed" is ready');
  assert.match(mail!.Text, /Your project "Mailed" was created\./);
});

test('invalid addresses, subjects and bodies are refused', async () => {
  const send = (to: string | null, subject: string | null, body: string | null) =>
    db.asSystem((sql) => sql`SELECT ub.send_email(${to}, ${subject}, ${body})`);
  await assert.rejects(send('not an address', 'S', 'B'), /Invalid email address/);
  await assert.rejects(send(null, 'S', 'B'), /Invalid email address/);
  await assert.rejects(send('a@b.c', 'Two\nlines', 'B'), /subject must be one line/);
  await assert.rejects(send('a@b.c', ' ', 'B'), /subject must be one line/);
  await assert.rejects(send('a@b.c', 'S', null), /needs a text body/);
  await assert.rejects(
    db.asSystem((sql) => sql`SELECT ub.send_email_to_user(${randomUUID()}, 'S', 'B')`),
    /No such user/,
  );
});

test("a deployment without an SMTP server: the email fails, as one the server refused, and its text (a login's link) isn't logged", async (t) => {
  const lines: string[] = [];
  for (const method of ['log', 'warn', 'error'] as const) {
    t.mock.method(console, method, (...said: unknown[]) => void lines.push(said.map(String).join(' ')));
  }
  const { 'db.location': _location, ...env } = database.env();
  const server = await start({ env: { ...env, UB_ENV: 'staging' }, features: [auth(), jobs(), email()] });
  try {
    const to = address();
    const [{ id }] = await db.asSystem(
      (sql) => sql<{ id: string }[]>`SELECT ub.send_email(${to}, 'Your link', 'https://app.example.com/secret-link') AS id`,
    );
    assert.match(await failure(id), /no email\.smtp\.host/);
    assert.ok(lines.some((line) => /warning: no email\.smtp\.host in staging: no email is sent/.test(line)), lines.join('\n'));
    assert.ok(!lines.some((line) => line.includes('secret-link')), lines.join('\n'));
  } finally {
    await server.close();
  }
});

test('on this machine without an SMTP server, emails are written to the log', async () => {
  const lines: string[] = [];
  await startWorker({ from: FROM, smtp: { ...smtp(1).smtp, host: '' } }, (line) => lines.push(line));
  const to = address();
  await db.asSystem((sql) => sql`SELECT ub.send_email(${to}, 'Logged', 'Hi there', '<p>Hi there</p>')`);
  const mine = () => lines.filter((line) => line.includes(to));
  const end = Date.now() + 10_000;
  while (mine().length === 0) {
    if (Date.now() > end) throw new Error('Timed out waiting for the email in the log');
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(mine(), [`Unobase: email to ${to}: Logged\nHi there`]);
});

test('a send_email job enqueued by hand: its payload is checked, and the job keeps what is wrong', async () => {
  await startWorker();
  const needs = 'A send_email job needs "to", "subject" and "text" strings: enqueue it with ub.send_email()';
  for (const [payload, error] of [
    [{ to: 'a@b.c', subject: 's' }, needs],
    [{ to: 'a@b.c', subject: 's', text: 1 }, needs],
    [{}, needs],
    [{ to: 'a@b.c', subject: 's', text: 't', html: 1 }, 'A send_email job\'s "html" must be a string'],
  ] as const) {
    const [{ id }] = await db.asSystem(
      (sql) => sql<{ id: string }[]>`SELECT ub.enqueue_job('send_email', ${sql.json(payload)}) AS id`,
    );
    assert.equal(await failure(id), error);
  }
});

/** The error of the job's first failed attempt, waiting for it. */
async function failure(id: string): Promise<string> {
  const end = Date.now() + 10_000;
  for (;;) {
    const [job] = await database.owner`SELECT last_error FROM ub.jobs WHERE id = ${id}`;
    if (job?.last_error) return job.last_error;
    if (Date.now() > end) throw new Error('Timed out waiting for a failed attempt');
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('when the mail server fails, the job fails and is retried', async () => {
  // Nothing listens on this port.
  await startWorker(smtp(1));
  const to = address();
  await db.asSystem((sql) => sql`SELECT ub.send_email(${to}, 'Retried', 'Later')`);
  const end = Date.now() + 10_000;
  for (;;) {
    const [job] = await database.owner`
      SELECT status, attempts, max_attempts, last_error FROM ub.jobs WHERE payload ->> 'to' = ${to}`;
    if (job && job.attempts >= 1 && job.status === 'pending') {
      assert.match(job.last_error, /ECONNREFUSED/, 'the SMTP error is kept');
      assert.equal(job.max_attempts, 12, 'over more than 2 hours: 5 attempts are over in 75 seconds');
      break;
    }
    if (Date.now() > end) throw new Error('Timed out waiting for a failed attempt');
    await new Promise((r) => setTimeout(r, 100));
  }
});
