/** Two rolling releases on one address. Run after building @unobase/client, with Docker running. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { createClient } from '@unobase/client';
import { startDatabase } from '../../framework/packages/testing/src/database.ts';

const docker = async (...args: string[]) => (await promisify(execFile)('docker', args, { timeout: 45_000 })).stdout.trim();
async function until(what: string, check: () => Promise<boolean>) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail('Timed out waiting for ' + what);
}

const root = resolve(import.meta.dirname, '../..');
const db = await startDatabase(join(import.meta.dirname, 'db'));
const services = new Set<StartedTestContainer>();
const sql = db.owner;
const migrations = db.copyDb();
const node = () => new GenericContainer('node:26.15.0-slim')
  .withNetwork(db.network).withWorkingDir('/repo')
  .withBindMounts(['tools/rollout', 'framework', 'node_modules'].map((path) => ({
    source: join(root, path), target: '/repo/' + path, mode: 'ro' as const,
  })))
  .withExposedPorts(3000).withStartupTimeout(120_000);

async function start(service: GenericContainer) {
  const running = await service.start();
  services.add(running);
  return running;
}

async function run() {
  const mail = await start(new GenericContainer('axllent/mailpit:v1.35.1')
    .withNetwork(db.network).withNetworkAliases('mail').withExposedPorts(8025)
    .withWaitStrategy(Wait.forHttp('/livez', 8025)));
  const proxy = await start(node().withCommand(['node', 'tools/rollout/proxy.ts']).withWaitStrategy(Wait.forHttp('/ready', 3000)));
  const url = `http://${proxy.getHost()}:${proxy.getMappedPort(3000)}`;
  const settings = {
    ...db.env(), 'apps.api.url': url, 'apps.web.url': url, 'db.host': 'postgres', 'db.port': '5432', 'db.location': '',
    'db.pool-size': '10', 'auth.cookie-secure': 'false', 'auth.rate-limit.enabled': 'true',
    'auth.rate-limit.login': '1', 'auth.rate-limit.signup': '10', 'auth.rate-limit.token': '10',
    'auth.rate-limit.authorize': '10', 'auth.rate-limit.userinfo': '60',
    'email.from': 'rollout@example.com', 'email.smtp.host': 'mail', 'email.smtp.port': '1025', 'email.smtp.security': 'none',
  };
  const launch = async (name: string, previous: string, version: number) => {
    console.log('Starting', name, 'version', version);
    // Recreate npm's workspace links inside Linux, including when the checkout is on Windows.
    const container = await start(node().withNetworkAliases(name)
      .withTmpFs({ '/repo/node_modules/@unobase': 'rw' })
      .withEnvironment({ SETTINGS: JSON.stringify(settings) })
      .withCommand(['sh', '-ec', `ln -s /repo/framework/packages/* /repo/node_modules/@unobase/; exec node tools/rollout/app.ts ${name} ${previous} ${version}`])
      .withWaitStrategy(Wait.forHttp('/api/health', 3000).forStatusCode(200)));
    return { name, container };
  };
  let active: Awaited<ReturnType<typeof launch>>[] = [];
  const route = async (removed = '') => {
    const names = [...active.map((copy) => copy.name), removed].join(' ');
    await docker('exec', proxy.getId(), 'sh', '-ec', `echo ${names} > /tmp/next && mv /tmp/next /tmp/routes`);
  };

  active = await Promise.all([launch('alpha', 'none', 1), launch('beta', 'none', 1)]);
  await route();

  const account = { email: 'reader@example.com', password: 'a-local-test-password', name: 'Reader' };
  let token = '';
  const call = (path: string, slot?: number, body?: object) => fetch(url + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(token && { authorization: 'Bearer ' + token }),
      ...(slot === undefined ? {} : { 'x-test-slot': String(slot) }),
      ...(body && { 'content-type': 'application/json' }),
    },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  const signup = await call('/api/auth/sign-up/email', 0, account);
  assert.equal(signup.status, 200);
  assert.equal(signup.headers.get('x-copy'), 'alpha');
  // One valid login allowed per minute. A second valid login on the other copy shares the counter.
  assert.equal((await call('/api/auth/sign-in/email', 0, account)).status, 200);
  assert.equal((await call('/api/auth/sign-in/email', 1, account)).status, 429);
  token = signup.headers.get('set-auth-token')!;
  assert.ok(token);
  const sessions = async () => {
    for (const [slot, copy] of active.entries()) {
      const me = await call('/me', slot);
      assert.equal(me.status, 200);
      assert.deepEqual(await me.json(), { copy: copy.name, email: account.email });
    }
  };
  await sessions();

  const client = createClient({ backendUrl: url, token });
  const channel = client.channel('updates');
  const received: number[] = [];
  const sent: number[] = [];
  const mailJobs: number[] = [];
  let joins = 0;
  let resyncs = 0;
  channel.onJoined(() => joins++);
  channel.onResync(() => resyncs++);
  channel.on<number>('written', (n) => received.push(n));
  let writing = true;
  let failure: unknown;
  const traffic = async () => {
    while (writing) {
      const n = sent.length + 1;
      const response = await call('/write', undefined, { n });
      assert.equal(response.status, 200, `write ${n}`);
      assert.deepEqual(await response.json(), { n, copy: response.headers.get('x-copy') });
      sent.push(n);
      await sleep(150);
    }
  };
  let writes: Promise<void> | undefined;
  try {
    await until('first subscription', async () => joins === 1);
    writes = traffic().catch((e) => { failure = e; });
    for (const [version, signal, names] of [[2, 'TERM', ['gamma', 'delta']], [3, 'KILL', ['epsilon', 'zeta']]] as const) {
      const change = version === 2 ? 'version text' : 'added_at timestamptz DEFAULT now()';
      writeFileSync(join(migrations, `migrations/V${version}__expand.sql`), `ALTER TABLE public.writes ADD COLUMN ${change};`);
      await db.migrate(migrations);
      const before = sent.length;
      await until('writes on the expanded table', async () => sent.length >= before + 3);
      const oldWriters = await sql`SELECT DISTINCT worker FROM public.writes WHERE n > ${before}`;
      assert.deepEqual(oldWriters.map((row) => row.worker).sort(), active.map((copy) => copy.name).sort());
      await sql`SELECT ub.schedule_job(${'schedule_' + version}, '0 0 1 1 *', 'tick')`;
      await sql`UPDATE ub.schedules SET next_run_at = now() - interval '1 second' WHERE name = ${'schedule_' + version}`;

      for (const name of names) {
        const old = active[0]!;
        const kind = 'held_' + old.name;
        const id = old.container.getId();
        await sql`SELECT ub.enqueue_job(${kind})`;
        await until('the job to start', async () => (await sql`SELECT 1 FROM public.runs WHERE kind = ${kind}`).length === 1);
        const fresh = await launch(name, old.name, version);
        const [capacity] = await sql`SELECT current_setting('max_connections')::int AS max, count(*)::int AS used
          FROM pg_stat_activity WHERE backend_type = 'client backend'`;
        assert.ok(capacity!.max >= 3 * (2 * Number(settings['db.pool-size']) + 3) + 3);
        assert.ok(capacity!.used <= capacity!.max - 3);
        console.log('Replacing', old.name, signal, 'connections', capacity!.used, '/', capacity!.max);
        const [queued] = await sql`SELECT ub.enqueue_job('work'),
          ub.send_email('inbox@example.com', ${name}, 'During replacement') AS mail`;
        mailJobs.push(queued!.mail);

        // A request already running on the retiring copy cannot finish until this transaction commits.
        let held!: Promise<Response>;
        const joined = joins;
        let started!: number;
        await sql.begin(async (lock) => {
          await lock`SELECT pg_advisory_xact_lock(7321)`;
          held = call('/hold', 0);
          await until('the request to reach PostgreSQL', async () =>
            (await lock`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 7321 AND NOT granted`).length === 1);
          active = [active[1]!, fresh];
          await route(old.name);
          started = Date.now();
          await docker('kill', '--signal=' + signal, id);
          // A stale proxy decision, separate from normal traffic.
          await until('the old listener to close', async () => (await call('/api/health', 2)).status === 502);
        });
        const response = await held;
        assert.equal(response.status, signal === 'TERM' ? 200 : 502);
        if (signal === 'TERM') assert.equal(await response.text(), old.name);
        console.log(old.name, 'in-flight request', response.status, 'stale route 502');
        assert.equal(await docker('wait', id), signal === 'TERM' ? '0' : '137');
        if (signal === 'TERM') assert.ok(Date.now() - started >= 10_000);
        await sessions();
        await until('the SDK to rejoin', async () => joins > joined);
        // The worker has exited. Move its lease deadline into the past to avoid a five-minute wait.
        const expired = await sql`UPDATE ub.jobs SET locked_until = now() - interval '1 second'
          WHERE kind = ${kind} AND status = 'running' AND claims = 1 AND locked_until > now() RETURNING id`;
        assert.equal(expired.length, 1);
        await until('lease recovery', async () => (await sql`SELECT 1 FROM ub.jobs WHERE kind = ${kind} AND status = 'done'`).length === 1);
        const runs = await sql`SELECT worker, attempt FROM public.runs WHERE kind = ${kind} ORDER BY attempt`;
        assert.deepEqual([...runs], [{ worker: old.name, attempt: 1 }, { worker: name, attempt: 2 }]);
        if (failure) throw failure;
      }
    }
    writing = false;
    await writes;
    if (failure) throw failure;
    await until('saved messages', async () => received.length >= sent.length);
    assert.deepEqual(received, sent);
    assert.equal(resyncs, 0);
    const rows = await sql`SELECT n FROM public.writes ORDER BY n`;
    assert.deepEqual(rows.map((row) => row.n), sent);
    // Sign-up also queues mail. Count only the messages submitted during the replacements.
    const jobs = () => sql`SELECT kind, status, claims FROM ub.jobs
      WHERE kind IN ('work', 'tick') OR id = ANY(${mailJobs}::bigint[])`;
    await until('jobs and schedules', async () => {
      const rows = await jobs();
      return rows.length >= 10 && rows.every((row) => row.status !== 'pending' && row.status !== 'running');
    });
    const completed = await jobs();
    assert.equal(completed.length, 10);
    for (const job of completed) assert.deepEqual([job.status, job.claims], ['done', 1], job.kind);
    for (const [kind, count] of [['work', 4], ['tick', 2]] as const) {
      const [runs] = await sql`SELECT count(*) AS total, count(DISTINCT job) AS jobs FROM public.runs WHERE kind = ${kind}`;
      assert.deepEqual([Number(runs!.total), Number(runs!.jobs)], [count, count]);
    }
    const inbox = await fetch(`http://${mail.getHost()}:${mail.getMappedPort(8025)}/api/v1/search?query=to:inbox@example.com`);
    const { messages } = await inbox.json() as { messages: { Subject: string }[] };
    assert.deepEqual(messages.map((m) => m.Subject).sort(), ['delta', 'epsilon', 'gamma', 'zeta']);
    assert.equal((await call('/api/auth/sign-out', 0, {})).status, 200);
    for (const slot of [0, 1]) assert.equal((await call('/me', slot)).status, 401);
    console.log(sent.length, 'writes and saved messages in order,', joins, 'joins, all jobs and emails accounted for');
  } finally {
    writing = false;
    await writes;
    client.realtime.close();
  }
}

try {
  await run();
} finally {
  await Promise.allSettled([...services].map((c) => c.stop()));
  await db.stop();
}
