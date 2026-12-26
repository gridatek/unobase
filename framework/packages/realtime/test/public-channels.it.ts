/**
 * Public channels (docs/features/realtime.md, "Public channels"): a game anyone may watch, logged in or not, and its players
 * play. What a visitor gets, and all they don't; who may send there, by the project's rule. Needs Docker.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { type Database, RealtimeSocket, type RunningServer, start, startDatabase } from '@unobase/testing';

import { realtime } from '../src/index.ts';

import { closeSockets, connect as connectTo, quiet, rpc as callOn, signup as signupOn, type User } from './users.ts';

const GAME = 'game:1';

let db: Database;
let server: RunningServer;
/** The channels the rule was asked about, and what `onMessage` got. */
let asked: string[] = [];
let sent: string[] = [];

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE TABLE public.players (
        game_id integer NOT NULL,
        user_id uuid    NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
        PRIMARY KEY (game_id, user_id)
    );
    GRANT SELECT, INSERT, DELETE ON public.players TO ub_caller;
    CREATE FUNCTION fn.play(game integer) RETURNS void LANGUAGE sql
      AS $$ INSERT INTO public.players (game_id, user_id) VALUES (game, ub.user_id()) $$;
    CREATE FUNCTION fn.stop_playing(game integer) RETURNS void LANGUAGE sql
      AS $$
        DELETE FROM public.players WHERE game_id = game AND user_id = ub.user_id();
        SELECT ub.recheck_channel('game:' || game, ub.user_id());
      $$;`);
  server = await start({
    env: db.env(),
    features: [
      auth(),
      rpc(),
      realtime({
        publicChannels: ['scores', 'game:*'],
        authorize: async (channel, ub) => {
          asked.push(channel);
          const [row] = await ub.db.transaction((sql) => sql`
            SELECT EXISTS (SELECT 1 FROM public.players WHERE 'game:' || game_id = ${channel} AND user_id = ub.user_id()) AS ok`);
          return (row as { ok: boolean }).ok || channel === 'members';
        },
        onMessage: async (channel, event, payload, ub) => {
          sent.push(event);
          await ub.broadcast(channel, event, payload as object);
        },
      }),
    ],
  });
});

beforeEach(() => {
  asked = [];
  sent = [];
});

after(async () => {
  closeSockets();
  await server?.close();
  await db?.stop();
});

const signup = () => signupOn(server);
const connect = (user: User, ...channels: string[]) => connectTo(user, channels, server);
const call = (user: User, name: string) => callOn(user, name, { game: 1 }, server);

const publish = (event: string, payload: object) => server.db.asSystem(() => server.publish('scores', event, payload));

/** An app with nobody logged in, in these channels. */
async function visit(...channels: string[]): Promise<RealtimeSocket> {
  const socket = new RealtimeSocket(server.port);
  await socket.opened();
  socket.send({ type: 'auth' });
  const { connection, ...ready } = await socket.next();
  assert.deepEqual([ready, typeof connection], [{ type: 'ready', user: null }, 'string']);
  for (const channel of channels) assert.equal((await socket.join(channel)).answer.type, 'joined');
  return socket;
}

/** A player of the game, in its channel. */
async function player() {
  const user = await signup();
  await call(user, 'play');
  return { user, socket: await connect(user, GAME) };
}

test('a visitor gets what is sent in a public channel, by the backend and by the players, and sees who plays', async () => {
  const { user, socket } = await player();
  socket.send({ type: 'track', channel: GAME, state: { name: 'Ada' } });
  await socket.next();

  const visitor = await visit('scores');
  const { answer } = await visitor.join(GAME);
  assert.deepEqual(answer.presence, [{ key: socket.key, user: user.id, state: { name: 'Ada' } }]);
  assert.equal(answer.public, true);

  await publish('goal', { by: 'Ada' });
  const saved = await visitor.next();
  assert.deepEqual([saved.channel, saved.event, saved.payload, saved.from], ['scores', 'goal', { by: 'Ada' }, null]);
  await server.broadcast(GAME, 'tick', { n: 1 });
  assert.deepEqual((await visitor.next()).payload, { n: 1 });
  socket.send({ type: 'send', channel: GAME, event: 'move', payload: { x: 3 } });
  assert.deepEqual((await visitor.next()).payload, { x: 3 });
  socket.send({ type: 'untrack', channel: GAME });
  assert.deepEqual((await visitor.next()).leaves, [{ key: socket.key, user: user.id }]);

  // Away, then back: what was saved meanwhile.
  visitor.close();
  await publish('goal', { by: 'Bob' });
  const { before } = await (await visit()).join('scores', saved.position);
  assert.deepEqual(before.map(({ payload }) => payload), [{ by: 'Bob' }]);
});

test('a visitor gets no other channel, and stays in theirs', async () => {
  const visitor = await visit(GAME);
  for (const channel of ['user', 'members', 'game', 'game:1:team', 'scores:1', `user:${(await signup()).id}`]) {
    assert.equal((await visitor.join(channel)).answer.code, 'unauthorized', channel);
  }
  assert.deepEqual(asked, []);
  await server.broadcast(GAME, 'tick', { n: 2 });
  assert.deepEqual((await visitor.next()).payload, { n: 2 });
});

test('a visitor only listens: nothing they send or show reaches anyone, nor the project', async () => {
  const { socket } = await player();
  asked = [];
  const visitor = await visit(GAME);
  for (const message of [{ type: 'send', event: 'move', payload: { x: 9 } }, { type: 'track', state: { name: 'Eve' } }]) {
    visitor.send({ ...message, channel: GAME });
    const { type, code, channel } = await visitor.next();
    assert.deepEqual([type, code, channel], ['error', 'listen_only', GAME]);
  }
  await quiet(socket, 300);
  assert.deepEqual([asked, sent], [[], []]);
  assert.deepEqual((await visit().then((other) => other.join(GAME))).answer.presence, []);
});

test('someone logged in listens as anyone, and sends once the rule lets them in, without joining again', async () => {
  const bob = await signup();
  const [watching, visitor] = [await connect(bob, GAME), await visit(GAME)];
  assert.deepEqual(asked, []); // thousands may watch: the rule is only for those who send

  watching.send({ type: 'send', channel: GAME, event: 'move', payload: {} });
  assert.equal((await watching.next()).code, 'listen_only');
  watching.send({ type: 'track', channel: GAME, state: {} });
  assert.equal((await watching.next()).code, 'listen_only');
  assert.deepEqual([asked, sent], [[GAME, GAME], []]);

  await call(bob, 'play');
  watching.send({ type: 'send', channel: GAME, event: 'move', payload: { x: 1 } });
  for (const socket of [watching, visitor]) assert.deepEqual((await socket.next()).payload, { x: 1 });
  watching.send({ type: 'track', channel: GAME, state: { name: 'Bob' } });
  for (const socket of [watching, visitor]) assert.deepEqual((await socket.next()).joins[0].state, { name: 'Bob' });
});

test('a player the rule refuses now: not among the members anymore, told, and still watching', async () => {
  const [{ user, socket }, visitor] = [await player(), await visit(GAME)];
  socket.send({ type: 'track', channel: GAME, state: { name: 'Ada' } });
  for (const each of [socket, visitor]) await each.next();

  await call(user, 'stop_playing');
  const told = [await socket.next(), await socket.next()];
  assert.deepEqual(told.map(({ type }) => type).sort(), ['error', 'presence']);
  assert.equal(told.find(({ type }) => type === 'error').code, 'listen_only');
  assert.deepEqual((await visitor.next()).leaves, [{ key: socket.key, user: user.id }]);

  socket.send({ type: 'send', channel: GAME, event: 'move', payload: {} });
  assert.equal((await socket.next()).code, 'listen_only');
  await server.broadcast(GAME, 'tick', { n: 3 });
  assert.deepEqual((await socket.next()).payload, { n: 3 });
});

test('a visitor who logs in on their connection; a wrong token closes it, and so does the end of a session', async () => {
  const bob = await signup();
  const visitor = await visit(GAME);
  visitor.send({ type: 'auth', token: bob.token });
  assert.equal((await visitor.next()).user.id, bob.id);
  assert.equal((await visitor.join('user')).answer.type, 'joined');
  await call(bob, 'play');
  visitor.send({ type: 'send', channel: GAME, event: 'move', payload: { x: 2 } });
  assert.deepEqual((await visitor.next()).payload, { x: 2 });

  const wrong = await visit(GAME);
  wrong.send({ type: 'auth', token: 'wrong' });
  assert.equal((await wrong.closed).code, 4401);

  await fetch(`http://localhost:${server.port}/api/auth/sign-out`, { method: 'POST', headers: { Authorization: `Bearer ${bob.token}` } });
  assert.equal((await visitor.closed).code, 4401);

  // The cookie of a session that ended: a visitor's, as anywhere.
  const back = new RealtimeSocket(server.port, { Cookie: bob.cookie, Origin: server.config.appUrl });
  await back.opened();
  back.send({ type: 'auth' });
  assert.equal((await back.next()).user, null);
});

test('publicChannels lists channels, or it is refused', async () => {
  const refused = (publicChannels: unknown) =>
    assert.throws(() => realtime({ publicChannels: publicChannels as string[] }), /publicChannels/, JSON.stringify(publicChannels));
  for (const list of ['scores', [1], [''], ['a b'], ['game:'], ['game*'], ['game:*x'], ['*'], ['*:1'], ['user'], ['user:*']]) refused(list);
  realtime({ publicChannels: ['scores', 'game:*', 'game:*:chat', 'users:online'] });

  // None: a login is needed, as without the option.
  const closed = await start({ env: db.env(), features: [auth(), realtime({ publicChannels: [] })] });
  try {
    const visitor = new RealtimeSocket(closed.port);
    await visitor.opened();
    visitor.send({ type: 'auth' });
    assert.equal((await visitor.next()).code, 'unauthorized');
    assert.equal((await visitor.closed).code, 4401);
  } finally {
    await closed.close();
  }
});
