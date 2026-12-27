/**
 * Guests in a game (docs/features/realtime.md, "Guests"): Better Auth's `anonymous` plugin makes a user without an email or a
 * password, for channels as for any user. What a guest sends and receives, a rule that knows them, what becomes of their
 * connection and their place when they sign up, log in or leave. The SQL is the guide's (docs/auth/plugins.md, "Guests").
 * Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { auth } from '@unobase/auth';
import type { Unobase } from '@unobase/core';
import { rpc } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { anonymous } from 'better-auth/plugins';

import { realtime } from '../src/index.ts';

import { closeSockets, connect as connectTo, rpc as callOn, signup as signupOn, type User } from './users.ts';

const PASSWORD = 'correct-horse-battery';
const ROOM = 'room:1';

let db: Database;
let server: RunningServer;

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    ALTER TABLE ub.users ADD COLUMN is_anonymous boolean DEFAULT false;

    CREATE FUNCTION public.is_guest() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
    AS $$
        SELECT coalesce((SELECT is_anonymous FROM ub.users WHERE id = ub.user_id()), false)
    $$;

    CREATE FUNCTION ub.job_delete_guests(payload jsonb) RETURNS void
    LANGUAGE sql
    AS $$
        DELETE FROM ub.users u
        WHERE u.is_anonymous
          AND NOT EXISTS (SELECT 1 FROM ub.sessions s WHERE s.user_id = u.id AND s.expires_at > now())
    $$;

    CREATE TABLE public.players (
        room_id integer NOT NULL,
        user_id uuid    NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
        score   integer NOT NULL DEFAULT 0,
        PRIMARY KEY (room_id, user_id)
    );
    ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own_players ON public.players USING (user_id = ub.user_id()) WITH CHECK (user_id = ub.user_id());
    CREATE POLICY backend_players ON public.players USING (NOT ub.is_authenticated() AND NOT ub.is_anonymous());
    GRANT SELECT, INSERT, UPDATE ON public.players TO ub_caller, ${db.env()['db.app-user']};
    CREATE FUNCTION fn.enter(room integer) RETURNS void LANGUAGE sql
      AS $$ INSERT INTO public.players (room_id, user_id) VALUES (room, ub.user_id()) $$;
    CREATE FUNCTION fn.who() RETURNS jsonb LANGUAGE sql
      AS $$ SELECT jsonb_build_object('guest', public.is_guest(), 'authenticated', ub.is_authenticated(), 'anonymous', ub.is_anonymous()) $$;
    COMMENT ON FUNCTION fn.who() IS '@public';`);
  let ub: Unobase;
  server = await start({
    env: db.env(),
    configure: (_app, backend) => void (ub = backend),
    features: [
      auth({
        plugins: [
          anonymous({
            onLinkAccount: async ({ anonymousUser: { user: guest }, newUser: { user } }) => {
              await ub.db.asSystem((sql) => sql`
                UPDATE public.players p SET user_id = ${user.id}
                WHERE p.user_id = ${guest.id}
                  AND NOT EXISTS (SELECT 1 FROM public.players own WHERE own.room_id = p.room_id AND own.user_id = ${user.id})`);
            },
          }),
        ],
      }),
      rpc(),
      realtime([
        {
          name: 'members',
          authorize: async (_channel, ub) => {
            const [row] = await ub.db.transaction((sql) => sql`SELECT NOT public.is_guest() AS ok`);
            return row!.ok;
          },
        },
        {
          name: 'room:*',
          authorize: async (channel, ub) => {
            const players = await ub.db.transaction((sql) => sql`
              SELECT 1 FROM public.players WHERE 'room:' || room_id = ${channel} AND user_id = ub.user_id()`);
            return players.length > 0;
          },
          onMessage: async (channel, _event, payload, ub) => {
            await ub.broadcast(channel, 'moved', { ...(payload as object), player: ub.getCurrentUserOrThrow().id });
          },
        },
      ]),
    ],
  });
});

after(async () => {
  closeSockets();
  await server?.close();
  await db?.stop();
});

const post = (path: string, body: object = {}, headers: Record<string, string> = {}) =>
  fetch(`http://localhost:${server.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

async function userOf(response: Response): Promise<User> {
  assert.equal(response.status, 200, await response.clone().text());
  const { user } = (await response.json()) as { user: { id: string } };
  return { id: user.id, token: response.headers.get('set-auth-token')!, cookie: response.headers.get('set-cookie')!.split(';')[0]! };
}

const guest = async () => userOf(await post('/api/auth/sign-in/anonymous'));
const connect = (user: User, ...channels: string[]) => connectTo(user, channels, server);
const call = (user: User, name: string, args: object = {}) => callOn(user, name, args, server);

/** A guest who is a player of the room. */
async function player(): Promise<User> {
  const user = await guest();
  await call(user, 'enter', { room: 1 });
  return user;
}

const places = async (user: User) => (await db.owner`SELECT 1 FROM public.players WHERE user_id = ${user.id}`).length;
const users = async (user: User) => (await db.owner`SELECT 1 FROM ub.users WHERE id = ${user.id}`).length;

test('a guest plays as any user: let in by the rule, known by their id, shown to the others, told apart', async () => {
  const ada = await guest();
  const outside = await connect(ada);
  assert.equal((await outside.join(ROOM)).answer.code, 'channel_forbidden');
  await call(ada, 'enter', { room: 1 });
  assert.equal((await outside.join(ROOM)).answer.type, 'joined');

  const [bob, cleo] = [await player(), await signupOn(server)];
  await call(cleo, 'enter', { room: 1 });
  const [b, c] = [await connect(bob, ROOM), await connect(cleo, ROOM)];
  b.send({ type: 'send', channel: ROOM, event: 'move', payload: { x: 3 } });
  for (const socket of [outside, b, c]) {
    assert.deepEqual(await socket.next(), { type: 'message', channel: ROOM, event: 'moved', payload: { x: 3, player: bob.id }, from: null });
  }

  b.send({ type: 'track', channel: ROOM, state: { name: 'Guest 2' } });
  const { joins } = await c.next();
  assert.deepEqual(joins, [{ key: b.key, user: bob.id, state: { name: 'Guest 2' } }]);

  // Their own channel, on the same session.
  const own = await connect(ada, 'user');
  await server.db.asSystem(() => server.notifyUser(ada.id, 'invited', { room: 2 }));
  assert.deepEqual(((m) => [m.channel, m.event, m.payload])(await own.next()), ['user', 'invited', { room: 2 }]);
});

test('a rule knows a guest, who is logged in: ub.is_anonymous() is for visitors', async () => {
  const [ada, cleo] = [await guest(), await signupOn(server)];
  assert.equal((await (await connect(ada)).join('members')).answer.code, 'channel_forbidden');
  assert.equal((await (await connect(cleo)).join('members')).answer.type, 'joined');
  assert.deepEqual(await call(ada, 'who'), { guest: true, authenticated: true, anonymous: false });
  assert.deepEqual(await call(cleo, 'who'), { guest: false, authenticated: true, anonymous: false });
  assert.deepEqual(await (await post('/api/rpc/who')).json(), { guest: false, authenticated: false, anonymous: true });
});

for (const [how, headers] of [
  ['token', (user: User) => ({ Authorization: `Bearer ${user.token}` })],
  ['cookie', (user: User) => ({ Cookie: user.cookie, Origin: server.config.appUrl })],
] as const) {
  test(`a guest who signs up (${how}): the new user has their place, the guest is gone, and out at once`, async () => {
    const ada = await player();
    const before = await connect(ada, ROOM);
    const email = `user-${randomUUID()}@example.com`;
    const signedUp = await userOf(await post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Ada' }, headers(ada)));
    assert.equal((await before.closed).code, 4401);
    assert.notEqual(signedUp.id, ada.id);
    assert.deepEqual([await places(ada), await places(signedUp), await users(ada)], [0, 1, 0]);
    await connect(signedUp, ROOM, 'members');
  });
}

test('a guest who logs in to the account they have: the same; its own place stays', async () => {
  const email = `user-${randomUUID()}@example.com`;
  const known = await userOf(await post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Ada' }));
  await call(known, 'enter', { room: 1 });
  const ada = await player();
  await call(ada, 'enter', { room: 2 });
  const before = await connect(ada, ROOM);
  const loggedIn = await userOf(
    await post('/api/auth/sign-in/email', { email, password: PASSWORD }, { Authorization: `Bearer ${ada.token}` }),
  );
  assert.equal(loggedIn.id, known.id);
  assert.equal((await before.closed).code, 4401);
  assert.deepEqual([await places(known), await places(ada), await users(ada)], [2, 0, 0]);
});

test('a guest who leaves: their account is deleted, and they are out at once', async () => {
  const ada = await player();
  const socket = await connect(ada, ROOM);
  assert.equal((await post('/api/auth/delete-anonymous-user', {}, { Authorization: `Bearer ${ada.token}` })).status, 200);
  assert.equal((await socket.closed).code, 4401);
  assert.deepEqual([await places(ada), await users(ada)], [0, 0]);
});

test('the guests whose session is over are deleted by the job; the others, and the users, stay', async () => {
  const [here, gone, cleo] = [await player(), await player(), await signupOn(server)];
  await db.owner`UPDATE ub.sessions SET expires_at = now() - interval '1 minute' WHERE user_id IN (${gone.id}, ${cleo.id})`;
  await server.db.asSystem((sql) => sql`SELECT ub.job_delete_guests('{}')`);
  assert.deepEqual([await users(here), await users(gone), await users(cleo), await places(gone)], [1, 0, 1, 0]);
});
