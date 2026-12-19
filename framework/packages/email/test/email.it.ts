/**
 * Email (docs/features/email.md): ub_email.send() and ub_email.send_to_user() in SQL enqueue send_email jobs, which the worker sends
 * over SMTP to a real Mailpit (the same image as Docker Compose). On PostgreSQL migrated by Flyway with the demo's
 * db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';

import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';

import { type Database, startDatabase } from '@unobase/testing';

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
    new GenericContainer('axllent/mailpit:v1.34.1')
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
async function startWorker(email = smtp(mailpit.getMappedPort(1025)), log?: (line: string) => unknown): Promise<JobWorker> {
  const worker = new JobWorker(db, { concurrency: 2, retentionDays: 7, pollMs: 100, scheduleMs: 100 });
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
  await database.owner`INSERT INTO ub_auth.users (id, email) VALUES (${user.id}, ${user.email})`;
  return user;
}

test('ub_email.send: text and HTML, from email.from, sent after the transaction commits', async () => {
  await startWorker();
  const to = address();
  await db.asSystem((sql) => sql`SELECT ub_email.send(${to}, 'Hello', 'Hi there', '<p>Hi <b>there</b></p>')`);

  const [mail] = await inbox(to);
  assert.equal(mail!.Subject, 'Hello');
  assert.deepEqual(mail!.From, { Name: 'Unobase Test', Address: 'no-reply@example.com' });
  assert.equal(mail!.Text.trim(), 'Hi there');
  assert.equal(mail!.HTML.trim(), '<p>Hi <b>there</b></p>');
});

test('nothing is sent when the transaction rolls back', async () => {
  const to = address();
  await assert.rejects(
    db.asSystem(async (sql) => {
      await sql`SELECT ub_email.send(${to}, 'Never', 'Never sent')`;
      throw new Error('roll back');
    }),
    /roll back/,
  );
  const [{ count }] =
    await database.owner`SELECT count(*)::int AS count FROM ub_jobs.jobs WHERE payload ->> 'to' = ${to}`;
  assert.equal(count, 0);
});

test('ub_email.send_to_user: by user id, from a request (the job runs as the user)', async () => {
  await startWorker();
  const user = await newUser();
  await db.asUser(user.id, (sql) => sql`SELECT ub_email.send_to_user(${user.id}, 'For you', 'Personal')`);
  const [mail] = await inbox(user.email);
  assert.equal(mail!.Subject, 'For you');
  const [job] = await database.owner`SELECT run_as, user_id FROM ub_jobs.jobs WHERE payload ->> 'to' = ${user.email}`;
  assert.deepEqual({ ...job }, { run_as: 'user', user_id: user.id });
});

test('the demo emails a project to its owner when it is created', async () => {
  await startWorker();
  const user = await newUser();
  await db.asUser(user.id, (sql) => sql`SELECT * FROM public.create_project('Mailed')`);
  const [mail] = await inbox(user.email);
  assert.equal(mail!.Subject, 'Your project "Mailed" is ready');
  assert.match(mail!.Text, /Your project "Mailed" was created\./);
});

test('invalid addresses, subjects and bodies are refused', async () => {
  const send = (to: string | null, subject: string | null, body: string | null) =>
    db.asSystem((sql) => sql`SELECT ub_email.send(${to}, ${subject}, ${body})`);
  await assert.rejects(send('not an address', 'S', 'B'), /Invalid email address/);
  await assert.rejects(send(null, 'S', 'B'), /Invalid email address/);
  await assert.rejects(send('a@b.c', 'Two\nlines', 'B'), /subject must be one line/);
  await assert.rejects(send('a@b.c', ' ', 'B'), /subject must be one line/);
  await assert.rejects(send('a@b.c', 'S', null), /needs a text body/);
  await assert.rejects(
    db.asSystem((sql) => sql`SELECT ub_email.send_to_user(${randomUUID()}, 'S', 'B')`),
    /No such user/,
  );
});

test('without an SMTP server, emails are written to the log', async () => {
  const lines: string[] = [];
  await startWorker({ from: FROM, smtp: { ...smtp(1).smtp, host: '' } }, (line) => lines.push(line));
  const to = address();
  await db.asSystem((sql) => sql`SELECT ub_email.send(${to}, 'Logged', 'Hi there', '<p>Hi there</p>')`);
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
  const needs = 'A send_email job needs "to", "subject" and "text" strings: enqueue it with ub_email.send()';
  for (const [payload, error] of [
    [{ to: 'a@b.c', subject: 's' }, needs],
    [{ to: 'a@b.c', subject: 's', text: 1 }, needs],
    [{}, needs],
    [{ to: 'a@b.c', subject: 's', text: 't', html: 1 }, 'A send_email job\'s "html" must be a string'],
  ] as const) {
    const [{ id }] = await db.asSystem(
      (sql) => sql<{ id: string }[]>`SELECT ub_jobs.enqueue('send_email', ${sql.json(payload)}) AS id`,
    );
    assert.equal(await failure(id), error);
  }
});

/** The error of the job's first failed attempt, waiting for it. */
async function failure(id: string): Promise<string> {
  const end = Date.now() + 10_000;
  for (;;) {
    const [job] = await database.owner`SELECT last_error FROM ub_jobs.jobs WHERE id = ${id}`;
    if (job?.last_error) return job.last_error;
    if (Date.now() > end) throw new Error('Timed out waiting for a failed attempt');
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('when the mail server fails, the job fails and is retried', async () => {
  // Nothing listens on this port.
  await startWorker(smtp(1));
  const to = address();
  await db.asSystem((sql) => sql`SELECT ub_email.send(${to}, 'Retried', 'Later')`);
  const end = Date.now() + 10_000;
  for (;;) {
    const [job] = await database.owner`
      SELECT status, attempts, last_error FROM ub_jobs.jobs WHERE payload ->> 'to' = ${to}`;
    if (job && job.attempts >= 1 && job.status === 'pending') {
      assert.match(job.last_error, /ECONNREFUSED/, 'the SMTP error is kept');
      break;
    }
    if (Date.now() > end) throw new Error('Timed out waiting for a failed attempt');
    await new Promise((r) => setTimeout(r, 100));
  }
});
