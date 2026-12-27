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

import type { UnobaseConfig } from '../../core/src/config.ts';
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

const smtp = (port: number): UnobaseConfig['email'] => ({
  from: FROM,
  smtp: { host: mailpit.getHost(), port, username: '', password: '', security: 'none' },
});

/** A worker that sends emails, like the backend's (server.ts). */
async function startWorker(
  email = smtp(mailpit.getMappedPort(1025)),
  log?: (line: string) => unknown,
): Promise<JobWorker> {
  const worker = new JobWorker(db, database.pool(APP_USER, APP_PASSWORD, 1), { concurrency: 2, retentionDays: 7, pollMs: 100, scheduleMs: 100 });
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

test('auth templates render in the worker, including SQL-only notifications and the SQL hook fallback', async (t) => {
  const server = await start({
    env: {
      ...database.env(),
      'email.from': FROM,
      'email.smtp.host': mailpit.getHost(),
      'email.smtp.port': String(mailpit.getMappedPort(1025)),
      'email.smtp.security': 'none',
      'email.templates.verification.subject': 'Welcome',
      'email.templates.verification.text': '{{to}}',
      'email.templates.verification.html': '<a href="{{ link }}">Verify</a>',
      'email.templates.password-reset.subject': 'Reset',
      'email.templates.password-reset.text': '{{ link }}',
      'email.templates.email-login.subject': 'Sign in',
      'email.templates.email-login.text': '{{ code }} or {{ link }}',
      'email.templates.passkey-added.subject': 'New passkey',
      'email.templates.passkey-added.text': '{{ passkeyName }}',
      'email.templates.provider-linked.subject': 'New login provider',
      'email.templates.provider-linked.text': '{{ providerName }}',
      'email.templates.two-factor-enabled.subject': 'Enabled',
      'email.templates.two-factor-enabled.text': '{{ link }}',
      'email.templates.two-factor-disabled.subject': 'Disabled',
      'email.templates.two-factor-disabled.text': '{{ link }}',
      'email.templates.recovery-code-used.subject': 'Recovery',
      'email.templates.recovery-code-used.text': '{{ codesLeft }} left',
      'email.templates.account-exists.subject': 'Exists',
      'email.templates.account-exists.text': '{{ link }}',
      'email.templates.password-changed.subject': 'Changed',
      'email.templates.password-changed.text': '{{ link }}',
      'email.templates.email-change.subject': 'New address',
      'email.templates.email-change.text': '{{ to }} to {{ newEmail }}',
      'email.templates.account-deleted.subject': 'Deleted',
      'email.templates.account-deleted.text': '{{ link }}',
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
    await sql`SELECT ub.send_password_reset_email(${user.id}, ${user.email}, ${link})`;
    await sql`SELECT ub.send_email_login_email(${user.email}, ${link}, '001234')`;
    await sql`SELECT ub.send_passkey_added_email(${user.email}, ${link}, 'My phone')`;
    await sql`SELECT ub.send_provider_linked_email(${user.email}, ${link}, 'GitHub')`;
    await sql`SELECT ub.send_two_factor_enabled_email(${user.email}, ${link})`;
    await sql`SELECT ub.send_two_factor_disabled_email(${user.email}, ${link})`;
    await sql`SELECT ub.send_recovery_code_used_email(${user.email}, ${link}, 0)`;
    await sql`SELECT ub.send_account_exists_email(${user.email}, ${link})`;
    await sql`SELECT ub.send_password_changed_email(${user.email}, ${link})`;
    await sql`SELECT ub.send_email_change_email(${user.email}, ${link}, 'ada@new.example')`;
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
    await sql`SELECT ub.send_verification_email(${user.id}, ${other}, ${link})`;
    await sql`SELECT ub.send_password_reset_email(${user.id}, ${other}, ${link})`;
  });
  assert.deepEqual((await inbox(other, 2)).map((m) => m.Subject).sort(), ['Reset', 'SQL verification']);
});

test("a template changes only what it has, and only the backend's own emails: a job of a request stays as written", async (t) => {
  const server = await start({
    env: {
      ...database.env(),
      'email.from': FROM,
      'email.smtp.host': mailpit.getHost(),
      'email.smtp.port': String(mailpit.getMappedPort(1025)),
      'email.smtp.security': 'none',
      'email.templates.passkey-added.html': '<a href="{{ link }}">{{passkeyName}}</a>',
      'email.templates.two-factor-enabled.subject': 'Hello',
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

const queued = async (to: string) =>
  (await database.owner`SELECT id, payload FROM ub.jobs WHERE payload ->> 'to' = ${to} ORDER BY id`) as unknown as {
    id: string;
    payload: { subject: string; text: string; validUntil?: string };
  }[];

test("ub.auth_email gets what the templates do: the address, the code, the passkey's and the provider's names, the codes left, the new address", async (t) => {
  await database.owner`
    CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb) RETURNS TABLE(subject text, body text, html text)
    LANGUAGE sql AS $$ SELECT kind, CAST(details AS text), NULL::text $$`;
  t.after(() => database.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)'));
  const to = address();
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.send_email_login_email(${to}, 'https://example.com', '001234')`;
    await sql`SELECT ub.send_passkey_added_email(${to}, 'https://example.com', 'My phone')`;
    await sql`SELECT ub.send_provider_linked_email(${to}, 'https://example.com', 'GitHub')`;
    await sql`SELECT ub.send_recovery_code_used_email(${to}, 'https://example.com', 3)`;
    await sql`SELECT ub.send_email_change_email(${to}, 'https://example.com', 'ada@new.example')`;
    await sql`SELECT ub.send_account_deleted_email(${to}, 'https://example.com')`;
  });
  assert.deepEqual(Object.fromEntries((await queued(to)).map(({ payload }) => [payload.subject, JSON.parse(payload.text)])), {
    email_login: { to, code: '001234' },
    passkey_added: { to, passkeyName: 'My phone' },
    provider_linked: { to, providerName: 'GitHub' },
    recovery_code_used: { to, codesLeft: 3 },
    email_change: { to, newEmail: 'ada@new.example' },
    account_deleted: { to },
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

test("an email whose link or code no longer works isn't sent, nor tried again", async () => {
  const user = { id: randomUUID(), email: address() };
  const link = 'https://example.com';
  const send = () =>
    db.asSystem(async (sql) => {
      await sql`SELECT ub.send_email_login_email(${user.email}, ${link}, '001234')`;
      await sql`SELECT ub.send_password_reset_email(${user.id}, ${user.email}, ${link})`;
      await sql`SELECT ub.send_verification_email(${user.id}, ${user.email}, ${link})`;
      await sql`SELECT ub.send_email_change_email(${user.email}, ${link}, 'ada@new.example')`;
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
