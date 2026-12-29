/** Exercise the backup workflow in docs/deploy/backups.md with disposable PostgreSQL, S3 and SMTP services. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { GenericContainer, Wait } from 'testcontainers';
import { parse } from 'yaml';

import { createUnobase } from '@unobase/core';
import { email } from '@unobase/email';
import { jobs } from '@unobase/jobs';
import { startDatabase } from '../framework/packages/testing/src/database.ts';
import { ownAuthority } from '../framework/packages/testing/src/tls.ts';

const guide = readFileSync(join(import.meta.dirname, '../docs/deploy/backups.md'), 'utf8').replaceAll('\r\n', '\n');
const workflow = parse(/```yaml\n([^]*?)```/.exec(guide)![1]!);
const script: string = workflow.jobs.backup.steps[0].run;
const db = await startDatabase();
const dir = mkdtempSync(join(tmpdir(), 'unobase-backup-'));
const pg = (...args: string[]) => execFileSync('docker', ['exec', db.container.getId(), ...args], { encoding: 'utf8' });
const user = db.container.getUsername();
const name = db.container.getDatabase();

try {
  const store = await new GenericContainer('rustfs/rustfs:1.1.0')
    .withNetwork(db.network).withNetworkAliases('files')
    .withEnvironment({ RUSTFS_ACCESS_KEY: 'test-access', RUSTFS_SECRET_KEY: 'test-secret' })
    .withExposedPorts(9000).withWaitStrategy(Wait.forHttp('/health', 9000)).start();
  const mail = await new GenericContainer('axllent/mailpit:v1.35.1')
    .withExposedPorts(1025, 8025).withWaitStrategy(Wait.forHttp('/livez', 8025)).start();
  try {
    // Keep the guide's TLS options and use the test server's own CA on the runner.
    const url = new URL(/postgresql:\/\/[^\s`]+/.exec(guide)![0]);
    assert.equal(url.searchParams.get('sslmode'), 'verify-full');
    url.username = user;
    url.password = db.container.getPassword();
    url.hostname = 'postgres';
    url.pathname = '/' + name;
    const ca = join(dir, 'root.crt');
    writeFileSync(ca, ownAuthority(db.container.getId(), ['postgres']));
    const config = ['live', 'vault'].map((remote) => `[${remote}]
type = s3
provider = Other
endpoint = http://files:9000
access_key_id = test-access
secret_access_key = test-secret
`).join('\n');
    const bash = (command: string) => execFileSync('bash', ['-ec', command
      .replaceAll('docker run --rm', `docker run --rm --network ${db.network.getName()}`)
      .replaceAll('$PWD:', process.platform === 'win32' ? '$(pwd -W):' : '$PWD:')], {
      cwd: dir, encoding: 'utf8',
      env: {
        ...process.env, MSYS_NO_PATHCONV: '1', RCLONE_CONF: config,
        DATABASE_URL: url.href, BACKUP_CA_FILE: ca.replaceAll('\\', '/'),
      },
    }).trim();
    // Use the workflow's rclone image and options for setup and verification too.
    const helper = /files\(\) \{[^]*?\n\}/.exec(script)![0];
    const files = (args: string) => bash(`${helper}\nfiles ${args}`);
    writeFileSync(join(dir, 'rclone.conf'), config);
    writeFileSync(join(dir, 'sample'), 'upload');
    for (const bucket of ['live:myapp', 'live:myapp-public', 'vault:myapp-backups']) {
      files(`mkdir --s3-no-check-bucket=false ${bucket}`);
    }
    const root = 'vault:myapp-backups/daily';
    for (const file of ['live:myapp/invoice', 'live:myapp-public/photo', `${root}/20000101T000000Z/old`, `${root}/keep/other`]) {
      files(`copyto /data/sample ${file}`);
    }
    const address = 'backup@example.com';
    await db.owner`SELECT ub.send_email(${address}, 'Invoice', 'Test message')`;
    await db.owner`SELECT ub.enqueue_job('in_progress')`;
    await db.owner`SELECT * FROM ub.claim_jobs(ARRAY['in_progress'], 1, 1)`;
    bash(script);
    const dirs = files(`lsf ${root} --dirs-only`).split(/\r?\n/).sort();
    assert.equal(dirs.length, 2);
    assert.equal(dirs[1], 'keep/');
    assert.match(dirs[0]!, /^\d{8}T\d{6}Z\/$/);
    const copy = root + '/' + dirs[0];
    for (const file of ['private/invoice', 'public/photo']) assert.equal(files(`cat ${copy}${file}`), 'upload');
    files(`cat ${copy}database.dump > restored.dump`);

    // The original sends the email after the dump. A restored worker sees the same pending job.
    const deliver = async (database: string, expected: number) => {
      const worker = await createUnobase({
        settings: {
          ...db.env(), 'db.name': database, 'email.from': 'test@example.com',
          'email.smtp.host': mail.getHost(), 'email.smtp.port': String(mail.getMappedPort(1025)), 'email.smtp.security': 'none',
        },
        features: [jobs(), email()],
      });
      try {
        await worker.start();
        const url = `http://${mail.getHost()}:${mail.getMappedPort(8025)}/api/v1/search?query=to:${address}`;
        for (let i = 0; i < 100; i++) {
          const inbox = await (await fetch(url)).json() as { messages: unknown[] };
          if (inbox.messages.length === expected) return;
          await sleep(100);
        }
        assert.fail(`Expected ${expected} messages in Mailpit`);
      } finally {
        await worker.close();
      }
    };
    await deliver(name, 1);
    execFileSync('docker', ['cp', join(dir, 'restored.dump'), db.container.getId() + ':/tmp/restored.dump']);
    pg('createdb', '-U', user, 'restored');
    pg('pg_restore', '-U', user, '-d', 'restored', '--no-owner', '--single-transaction', '/tmp/restored.dump');
    const query = (sql: string) => pg('psql', '-U', user, '-d', 'restored', '-Atc', sql).trim();
    assert.equal(query("SELECT status FROM ub.jobs WHERE kind='in_progress'"), 'running');
    assert.equal(query("SELECT claims FROM ub.claim_jobs(ARRAY['in_progress'], 1)"), '2');
    await deliver('restored', 2);
    console.log('Restored the scheduled backup, both file stores and the jobs. Mailpit received the email twice.');
  } finally {
    await Promise.all([store.stop(), mail.stop()]);
  }
} finally {
  await db.stop();
  rmSync(dir, { recursive: true, force: true });
}
