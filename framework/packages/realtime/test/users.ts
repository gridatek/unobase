/** What the suites need: a user, their socket, and channels to join. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSocket, type RealtimeSocket, type RunningServer } from '@unobase/testing';

import type { RealtimeChannel } from '../src/index.ts';

/** Rooms for every user, and a project's channel for its owner. */
export const CHANNELS: RealtimeChannel[] = [
  { name: 'room:*', authorize: () => true },
  {
    name: 'project:*',
    authorize: async (channel, ub) => {
      const found = await ub.db.transaction((sql) => sql`
        SELECT 1 FROM public.projects WHERE 'project:' || id = ${channel} AND owner_id = ub.user_id()`);
      return found.length > 0;
    },
  },
];

export interface User {
  id: string;
  token: string;
  /** The session's cookie, as the backend set it. */
  cookie: string;
}

export async function signup(on: RunningServer): Promise<User> {
  const response = await fetch(`http://localhost:${on.port}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `user-${randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' }),
  });
  assert.equal(response.status, 200);
  const { user } = (await response.json()) as { user: { id: string } };
  return { id: user.id, token: response.headers.get('set-auth-token')!, cookie: response.headers.get('set-cookie')!.split(';')[0]! };
}

/** Calls a SQL function as the user. */
export async function rpc(user: User, name: string, args: object, on: RunningServer): Promise<any> {
  const response = await fetch(`http://localhost:${on.port}/api/rpc/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify(args),
  });
  assert.ok(response.ok, `${name}: ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : undefined;
}

export type Joined = RealtimeSocket & {
  /** `ready.connection`: its key among the members. */
  key: string;
  /** The members of the last channel joined. */
  members: any[];
};

const sockets: RealtimeSocket[] = [];

/** A socket of the user, that joined the channels. */
export async function connect(user: User, channels: string[], on: RunningServer): Promise<Joined> {
  const opened = await openSocket(on.port, { token: user.token });
  sockets.push(opened);
  assert.deepEqual([opened.ready.type, opened.ready.user?.id], ['ready', user.id], JSON.stringify(opened.ready));
  const socket = Object.assign(opened, { key: opened.ready.connection as string, members: [] as any[] });
  for (const channel of channels) {
    const { answer } = await socket.join(channel);
    assert.equal(answer.type, 'joined');
    socket.members = answer.presence;
  }
  return socket;
}

/** Asserts that nothing arrives for a while. */
export async function quiet(socket: RealtimeSocket, ms = 700): Promise<void> {
  const message = await socket.next(ms).catch(() => 'quiet');
  assert.equal(message, 'quiet', `unexpected message: ${JSON.stringify(message)}`);
}

export function closeSockets(): void {
  for (const socket of sockets) socket.close();
}
