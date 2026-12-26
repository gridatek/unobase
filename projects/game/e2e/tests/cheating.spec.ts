import { setTimeout as wait } from 'node:timers/promises';

import { expect, test } from '@playwright/test';
import { type Channel, createClient, type UnobaseClient } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import { anonymousClient } from 'better-auth/client/plugins';

import type { Database, Tables } from '../../shared/types';
import { newGame } from './pages';

type Cell = { x: number; y: number };

/** The app's own code can be changed by whoever plays: here is one that sends what it wants, with @unobase/client in Node. */
const clients: UnobaseClient<Database>[] = [];
test.afterEach(() => clients.splice(0).forEach((client) => client.realtime.close()));

/** Someone in the game's channel: a visitor, or a guest. */
async function someone(backendUrl: string, game: string, { guest = true } = {}) {
  const client = createClient<Database>({ backendUrl });
  clients.push(client);
  if (guest) {
    const authClient = createAuthClient({ ...client.authOptions, plugins: [anonymousClient()] });
    expect((await authClient.signIn.anonymous()).error).toBeNull();
  }
  const channel = client.channel(`game:${game}`);
  await new Promise<void>((resolve) => void channel.onJoined(resolve));
  return { client, channel };
}

/** The error that answers what is sent. */
function refused(channel: Channel, event: string, payload?: unknown): Promise<string> {
  return new Promise((resolve) => {
    const remove = channel.onError(({ code }) => {
      remove();
      resolve(code);
    });
    channel.send(event, payload);
  });
}

test('a player sends a direction, and nothing else: the backend says where they are', async ({ baseURL }) => {
  const game = newGame();
  const [ada, visitor] = [await someone(baseURL!, game), await someone(baseURL!, game, { guest: false })];
  const placed = await ada.client.rpc('play', { game, name: 'Ada' });
  const seen: Tables<'players'>[] = [];
  visitor.channel.on('player', (player: Tables<'players'>) => seen.push(player));

  for (const move of [{ x: 9, y: 9 }, { direction: 'far' }, { direction: 'constructor' }, { direction: ['up'] }, null, 'up']) {
    expect(await refused(ada.channel, 'move', move), JSON.stringify(move)).toBe('invalid_move');
  }
  expect(await refused(ada.channel, 'player', { ...placed, score: 1000 })).toBe('invalid_move');

  // To the edge of the board, and not further.
  for (let i = 0; i < 12; i++) ada.channel.send('move', { direction: 'left' });
  await expect.poll(() => seen.at(-1)?.x ?? placed.x).toBe(0);
  const [now] = await visitor.client.rpc('players', { game });
  expect([now!.x, now!.y]).toEqual([0, placed.y]);
  expect(seen.length).toBeLessThanOrEqual(placed.x + 1); // and `play` itself, if it came late
});

test("who doesn't play only watches: a visitor, and a guest who isn't in this game", async ({ baseURL }) => {
  const game = newGame();
  const ada = await someone(baseURL!, game);
  await ada.client.rpc('play', { game: newGame(), name: 'Ada' });
  const visitor = await someone(baseURL!, game, { guest: false });
  for (const { channel } of [ada, visitor]) expect(await refused(channel, 'move', { direction: 'up' })).toBe('listen_only');
  await expect(visitor.client.rpc('play', { game, name: 'Eve' })).rejects.toMatchObject({ status: 401 });
  expect(await visitor.client.rpc('players', { game })).toEqual([]);
});

test('two players on the coin at the same moment: one point', async ({ baseURL }) => {
  const game = newGame();
  const channels = await Promise.all(['Ada', 'Bob'].map(async (name) => {
    const { client, channel } = await someone(baseURL!, game);
    await client.rpc('play', { game, name });
    return channel;
  }));
  const visitor = await someone(baseURL!, game, { guest: false });
  let [coin] = (await visitor.client.rpc('game', { game })).map(({ coin_x, coin_y }) => ({ x: coin_x, y: coin_y }));
  visitor.channel.on('coin', (next: { x: number; y: number }) => (coin = next));
  const scores = new Map<string, number>();
  const taken: { player: Cell; coin: Cell }[] = [];
  visitor.channel.on('player', ({ id, x, y, score }: Tables<'players'>) => {
    if (score > (scores.get(id) ?? 0)) taken.push({ player: { x, y }, coin: coin! });
    scores.set(id, score);
  });

  // Both to the same corner, then over the whole board, side by side: they are on the coin together.
  const row = (direction: string) => [...Array<string>(9).fill(direction), 'down'];
  const path = [...Array<string>(9).fill('left'), ...Array<string>(9).fill('up'), ...Array.from({ length: 10 }, (_, y) => row(y % 2 ? 'left' : 'right')).flat()];
  for (const direction of path) {
    for (const channel of channels) channel.send('move', { direction });
    await wait(40); // 30 messages a second at most
  }
  await wait(500);
  expect(taken.length).toBeGreaterThan(0);
  for (const { player, coin } of taken) expect(player).toEqual(coin);
});
