# game

A small game on Unobase: take the coins before the others do. An example project, in plain TypeScript (Vite, no framework).

- **Anyone with the link watches,** without logging in: the game's channel is [public](../../docs/features/realtime.md#public-channels).
- **Playing takes a name, not an account:** a player is a [guest](../../docs/auth/plugins.md#guests) (`frontend/src/main.ts`).
- **The backend decides** (`backend/src/game.ts`): the app sends a direction, `up` or `left`, and the backend says where the player
  is and who took the coin. An app changed by its player can't go further, nor win a point
  ([`onMessage`](../../docs/features/realtime.md#checking-what-the-app-sends-onmessage)).
- **Signing up keeps the score:** the guest's players become the new user's (`backend/src/main.ts`, `keepPlayers`).
- **Who is here is on the board.** Who left keeps their score, and comes back where they were.
- **Its SQL** (`unobase/db`): the games and the players, the functions the app calls, and a job that deletes, every night, the
  guests who can't come back.

## Run it

```bash
npx nx dev game-backend     # the services in Docker, the migrations, then the backend
npx nx serve game-frontend  # the frontend, in another terminal
```

- The game: http://localhost:10800. Open its address in another browser to watch, or to play against yourself.
- API: http://localhost:10801
- The emails (Mailpit): http://localhost:10805

Its browser tests, with both running:

```bash
npx nx run game-e2e:e2e
```
