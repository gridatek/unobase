/**
 * The examples' functions, and their channels' rules, filter their rows themselves (docs/auth/authentication.md, "Whose rows"): with every policy
 * switched off, a user still reads and changes only their own. The policies stay, as a second lock. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { type Database, DEMO_DB, openSocket, start, startDatabase } from '@unobase/testing';

import { channels as demoChannels } from '../../../../projects/demo/backend/src/channels.ts';
import { buckets as helpdeskBuckets } from '../../../../projects/helpdesk/backend/src/buckets.ts';
import { channels as helpdeskChannels } from '../../../../projects/helpdesk/backend/src/channels.ts';
import { auth } from '../../auth/src/index.ts';
import { realtime, type RealtimeChannel } from '../../realtime/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';
import { type StoragePolicy, storage } from '../../storage/src/index.ts';

const HELPDESK_DB = join(DEMO_DB, '../../../helpdesk/unobase/db');
const FORBIDDEN = 'channel_forbidden';

interface User {
  id: string;
  rpc(name: string, args?: object): Promise<{ status: number; body: any }>;
  /** `joined`, or why not. */
  joins(channel: string): Promise<string>;
  /** Its id. */
  uploads(bucket: string): Promise<string>;
  /** The answer's status. */
  downloads(file: string): Promise<number>;
}

/** The example's backend on its own database, with row-level security off on each of its tables. */
async function withoutPolicies(
  folder: string,
  channels: RealtimeChannel[],
  run: (signup: () => Promise<User>, db: Database) => Promise<void>,
  buckets?: StoragePolicy['buckets'],
): Promise<void> {
  const db = await startDatabase(folder);
  const files = await mkdtemp(join(tmpdir(), 'unobase-own-rows-'));
  try {
    const tables = await db.owner`
      SELECT oid::regclass::text AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relrowsecurity`;
    assert.ok(tables.length > 0, 'the example has policies');
    for (const { name } of tables) await db.owner.unsafe(`ALTER TABLE ${name} DISABLE ROW LEVEL SECURITY`);

    const server = await start({
      env: { ...db.env(), 'storage.local.path': files },
      features: [auth(), rpc(), storage({ buckets }), realtime(channels)],
    });
    try {
      const base = `http://localhost:${server.port}`;
      const post = async (path: string, body: object, token?: string) => {
        const response = await fetch(`${base}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify(body),
        });
        return { response, answer: { status: response.status, body: (await response.json()) as any } };
      };
      await run(async () => {
        const { response, answer } = await post('/api/auth/sign-up/email', {
          email: `rows-${randomUUID()}@example.com`,
          password: 'correct-horse-battery',
          name: '',
        });
        assert.equal(answer.status, 200);
        const id = answer.body.user.id as string;
        const token = response.headers.get('set-auth-token')!;
        return {
          id,
          rpc: async (name, args = {}) => (await post(`/api/rpc/${name}`, args, token)).answer,
          joins: async (channel) => {
            const socket = await openSocket(server.port, { token });
            const { answer } = await socket.join(channel);
            socket.close();
            return answer.code ?? answer.type;
          },
          uploads: async (bucket) => {
            const body = new FormData();
            body.set('bucket', bucket);
            body.set('file', new Blob(['a screenshot'], { type: 'image/png' }), 'screenshot.png');
            const sent = await fetch(`${base}/api/storage/files`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body });
            assert.equal(sent.status, 201);
            return ((await sent.json()) as { id: string }).id;
          },
          downloads: async (file) =>
            (await fetch(`${base}/api/storage/files/${file}`, { headers: { Authorization: `Bearer ${token}` } })).status,
        };
      }, db);
    } finally {
      await server.close();
    }
  } finally {
    await db.stop();
    await rm(files, { recursive: true, force: true });
  }
}

test("the demo, without its policies: only my projects and my profile, also by another user's id", async () => {
  await withoutPolicies(DEMO_DB, demoChannels, async (signup) => {
    const [alice, bob] = [await signup(), await signup()];
    const { body: project } = await alice.rpc('create_project', { project_name: "Alice's" });
    assert.equal(project.owner_id, alice.id);
    await alice.rpc('set_avatar', { file_id: null });

    assert.deepEqual(await bob.rpc('list_my_projects'), { status: 200, body: [] });
    assert.deepEqual(await bob.rpc('delete_project', { project_id: project.id }), { status: 200, body: false });
    assert.equal((await bob.rpc('my_profile')).body.user_id, bob.id);
    for (const channel of [`project:${project.id}`, 'project:none', 'room:other']) assert.equal(await bob.joins(channel), FORBIDDEN, channel);
    assert.equal(await bob.joins('room:lobby'), 'joined');

    assert.equal(await alice.joins(`project:${project.id}`), 'joined');
    assert.equal((await alice.rpc('list_my_projects')).body.length, 1);
    assert.equal((await alice.rpc('my_profile')).body.user_id, alice.id);
    assert.deepEqual(await alice.rpc('delete_project', { project_id: project.id }), { status: 200, body: true });
  });
});

test('the helpdesk, without its policies: a ticket is its customer’s and the agents’, nobody else’s', async () => {
  await withoutPolicies(HELPDESK_DB, helpdeskChannels, async (signup, db) => {
    const [alice, bob, agent] = [await signup(), await signup(), await signup()];
    await db.owner`SELECT ub.grant_role(${agent.id}, 'agent')`;
    const { body: ticket } = await alice.rpc('open_ticket', { subject: 'Broken', body: 'It is broken' });
    const ticket_id = ticket.id;

    assert.deepEqual((await bob.rpc('my_tickets')).body, []);
    assert.equal((await bob.rpc('ticket_messages', { ticket_id })).status, 404);
    assert.equal((await bob.rpc('reply', { ticket_id, body: 'Me too' })).status, 404);
    assert.equal((await bob.rpc('close_ticket', { ticket_id })).status, 404);
    for (const channel of [`ticket:${ticket_id}`, 'ticket:none', 'agents']) assert.equal(await bob.joins(channel), FORBIDDEN, channel);
    assert.equal(await agent.joins('agents'), 'joined');
    for (const channel of [`ticket:${randomUUID()}`, 'ticket:none']) assert.equal(await agent.joins(channel), FORBIDDEN, channel);

    for (const user of [alice, agent]) {
      assert.equal(await user.joins(`ticket:${ticket_id}`), 'joined');
      assert.equal((await user.rpc('reply', { ticket_id, body: 'Here' })).status, 200);
      assert.equal((await user.rpc('ticket_messages', { ticket_id })).status, 200);
    }

    // A message's file: the ticket's customer and the agents read it, once it is in a message.
    const file_id = await alice.uploads('attachments');
    assert.deepEqual([await alice.downloads(file_id), await agent.downloads(file_id)], [200, 404]);
    // Bob can't have it by naming it in a message of his own.
    const { body: other } = await bob.rpc('open_ticket', { subject: 'Curious', body: 'What do they send?' });
    const steal = await bob.rpc('reply', { ticket_id: other.id, body: 'Mine', file_id, file_name: 'x' });
    assert.equal(steal.status, 400);
    // Without its name, the page would have nothing to show for it. Refused, the file is still there to send.
    for (const file_name of [undefined, null, ' ']) {
      assert.equal((await alice.rpc('reply', { ticket_id, body: 'See', file_id, file_name })).status, 400);
    }
    const { body: sent } = await alice.rpc('reply', { ticket_id, body: 'See', file_id, file_name: 'screenshot.png' });
    assert.deepEqual([sent.file_id, sent.file_name], [file_id, 'screenshot.png']);
    assert.deepEqual([await alice.downloads(file_id), await agent.downloads(file_id), await bob.downloads(file_id)], [200, 200, 404]);
    const answer = await agent.uploads('attachments');
    assert.equal((await agent.rpc('reply', { ticket_id, body: 'Try this', file_id: answer, file_name: 'fix.png' })).status, 200);
    assert.deepEqual([await alice.downloads(answer), await bob.downloads(answer)], [200, 404]);
    assert.equal((await alice.rpc('close_ticket', { ticket_id })).body.status, 'closed');
  }, helpdeskBuckets);
});
