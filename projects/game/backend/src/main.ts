/**
 * The game's backend: Hono with the Unobase features it uses (docs/get-started/backend.md). The game itself is in game.ts.
 *
 * Run: npx nx dev game-backend (unobase up, then this backend in dev mode)
 */
import { createServer } from 'node:http';

import { getRequestListener } from '@hono/node-server';
import { auth } from '@unobase/auth';
import { email } from '@unobase/email';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { realtime } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { anonymous } from 'better-auth/plugins';
import { Hono } from 'hono';

import type { Tables } from '../../shared/types.ts';
import { game } from './game.ts';

const app = new Hono();
const ub = await mountUnobase(app, {
  features: [
    // Guests: they play without an account (docs/auth/plugins.md, "Guests").
    auth({
      plugins: [anonymous({ onLinkAccount: ({ anonymousUser, newUser }) => keepPlayers(anonymousUser.user.id, newUser.user.id) })],
    }),
    rpc(),
    realtime([game]),
    jobs(),
    email(),
  ],
});
app.onError(unobaseErrorHandler(ub));
app.notFound(unobaseNotFoundHandler());

/** A guest signs up or logs in: their players are that user's, but in the games where the user has one already. */
async function keepPlayers(guest: string, user: string): Promise<void> {
  await ub.db.asSystem(async (sql) => {
    const players = await sql<Tables<'players'>[]>`
      UPDATE public.players p SET user_id = ${user}
      WHERE p.user_id = ${guest}
        AND NOT EXISTS (SELECT 1 FROM public.players own WHERE own.game_id = p.game_id AND own.user_id = ${user})
      RETURNING p.*`;
    for (const player of players) await ub.broadcast(`game:${player.game_id}`, 'player', player);
  });
}

const server = createServer(getRequestListener(app.fetch));
await ub.start(server);
server.listen(ub.config.port, () => ub.log(`listening on port ${ub.config.port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void ub.close());
    void ub.stop();
  });
}
