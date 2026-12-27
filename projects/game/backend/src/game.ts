import { ApiError } from '@unobase/core';
import type { RealtimeChannel } from '@unobase/realtime';

import type { Tables } from '../../shared/types.ts';

/** What a direction changes: [x, y], from the top left corner. */
const STEPS: ReadonlyMap<unknown, readonly [number, number]> = new Map([
  ['up', [0, -1]],
  ['down', [0, 1]],
  ['left', [-1, 0]],
  ['right', [1, 0]],
]);

/**
 * The channel of each game (docs/features/realtime.md): anyone watches, the players move. An app only sends a
 * direction: where a player is, and their score, are the backend's.
 */
export const game: RealtimeChannel = {
  name: 'game:*',
  public: true,

  authorize: async (channel, ub) => {
    const players = await ub.db.transaction((sql) => sql`
      SELECT 1 FROM public.players WHERE game_id = ${channel.slice('game:'.length)} AND user_id = ub.user_id()`);
    return players.length > 0;
  },

  onMessage: async (channel, event, payload, ub) => {
    const step = event === 'move' ? STEPS.get((payload as { direction?: unknown } | null)?.direction) : undefined;
    if (!step) throw ApiError.badRequest('invalid_move', 'A move is { direction }: up, down, left or right');
    const [dx, dy] = step;
    const id = channel.slice('game:'.length);

    await ub.db.transaction(async (sql) => {
      // One move at a time in a game: two players never take the same coin.
      await sql`SELECT 1 FROM public.games WHERE id = ${id} FOR UPDATE`;
      const [moved] = await sql<(Tables<'players'> & { on_coin: boolean })[]>`
        UPDATE public.players p
        SET x = p.x + ${dx}, y = p.y + ${dy},
            score = p.score + CAST((p.x + ${dx}, p.y + ${dy}) = (g.coin_x, g.coin_y) AS integer)
        FROM public.games g
        WHERE g.id = ${id} AND p.game_id = g.id AND p.user_id = ub.user_id()
          AND p.x + ${dx} BETWEEN 0 AND 9 AND p.y + ${dy} BETWEEN 0 AND 9
        RETURNING p.*, (p.x, p.y) = (g.coin_x, g.coin_y) AS on_coin`;
      if (!moved) return; // the edge of the board
      const { on_coin, ...player } = moved;
      await ub.broadcast(channel, 'player', player);
      if (!on_coin) return;
      const [coin] = await sql<{ x: number; y: number }[]>`
        UPDATE public.games SET coin_x = random(0, 9), coin_y = random(0, 9) WHERE id = ${id}
        RETURNING coin_x AS x, coin_y AS y`;
      await ub.broadcast(channel, 'coin', coin);
    });
  },
};
