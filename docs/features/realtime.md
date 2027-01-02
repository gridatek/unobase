# Realtime

> Status: built.

Your app joins a channel. It receives what your backend sends there, sends to the others, and sees who is there.

## Start here: the app loads its data again

Most apps need only this: something changed, so load it again. Your backend says so to the user, and the app reads the data as it always does.

```sql
-- Your backend, in the function that creates the project (in Node: ub.notifyUser)
PERFORM ub.notify_user(owner_id, 'project_created', jsonb_build_object('id', project_id));
```

```ts
// The app: a website, a phone app, a game
const channel = client.channel('user'); // the logged-in user's own, on all their devices

channel.onJoined(loadProjects); // at first, and after a lost connection
channel.on('project_created', loadProjects);
channel.on('project_deleted', loadProjects);

// When this part of the app closes
channel.leave();
```

With `realtime()` among [your backend's features](../get-started/backend.md), there is nothing else to write: `user` is always allowed, and the message leaves once the change is saved. `loadProjects` is your own `client.rpc` call, so the user sees only what they may.

## A channel for several users

A game, a chat, a document people edit together. The channel is in [a list in your backend](#channels), which says who may join. The app also sends:

```ts
const channel = client.channel('room:42');

channel.onJoined(loadGame);
channel.on('moved', ({ player, x, y }: Moved) => move(player, x, y)); // from your backend, or from the others

// When the player clicks. False when it couldn't be sent: the app isn't in the channel yet, or lost its connection
board.onclick = ({ x, y }) => channel.send('move', { x, y });
```

```ts
// Your backend, in Node…
await ub.publish('room:42', 'started', { round: 1 });
```

```sql
-- … or in SQL
PERFORM ub.publish('room:42', 'started', jsonb_build_object('round', 1));
```

Then, when you need it: [a table's changes](#following-a-table) without a trigger to write, [your backend checks what the app sends](#checking-what-the-app-sends-onmessage), [who is there](#who-is-there), and [people who only watch](#public-channels).

A whole game to read and to run: `projects/game`, where guests play, anyone watches, and the backend checks each move.

An app has **one connection** (a WebSocket), whatever the number of its channels. Calls stay plain HTTP (`/api/rpc`, `/api/auth`, `/api/storage`).

See also: [client.md](../get-started/client.md) · [backend.md](../get-started/backend.md) · [authentication.md](../auth/authentication.md) · [architecture.md](../contributing/architecture.md)

## Saved, or not

Your backend chooses for each message. The app does nothing different: both arrive in `channel.on`.

| | `ub.publish` | `ub.broadcast` |
|---|---|---|
| Who gets it | Everyone in the channel, and who was away, when they come back | Who is in the channel now |
| Saved | Yes, with the change it announces | No |
| For | What nobody may miss: a new comment, "your export is ready", a game that started | What only matters now: a move, someone typing, a cursor |

What an app sends with `channel.send` isn't saved.

## Channels

A channel is a name. There is nothing to create: it is there as soon as an app joins it, or your backend sends to it.

- **`user`**: the logged-in user's own, on all their devices. Always allowed. Your backend sends to it with `ub.notifyUser(userId, …)`, or names it `user:<user id>`.
- **Your own**, in a list in your backend, each with its rules:

```ts
// channels.ts
import type { RealtimeChannel } from '@unobase/realtime';

/** A project's channel, and its id. */
const PROJECT = /^project:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export const channels: RealtimeChannel[] = [
  // Every agent.
  { name: 'agents', authorize: (_channel, ub) => ub.hasRole('agent') },
  // A project's, for its owner.
  {
    name: 'project:*',
    authorize: async (channel, ub) => {
      const id = PROJECT.exec(channel)?.[1];
      if (!id) return false;
      const found = await ub.db.transaction((sql) => sql`
        SELECT 1 FROM public.projects WHERE id = ${id} AND owner_id = ub.user_id()`);
      return found.length > 0;
    },
  },
];
```

```ts
// main.ts, among the features
realtime(channels),
```

| | |
|---|---|
| `name` | `agents`, or `project:*`, where `*` is any one part of the name |
| `authorize(channel, ub)` | Who may join, and send |
| `public: true` | [Anyone may listen](#public-channels) |
| `onMessage(channel, event, payload, ub)` | [Gets what the app sends](#checking-what-the-app-sends-onmessage), to check it |
| `presenceState(channel, state, ub)` | [What a member shows the others](#who-is-there) |

Who may do what:

| The channel has | Listen | Send, and be shown |
|---|---|---|
| `authorize` | Who it lets in | Who it lets in |
| `public: true` | Everyone | Nobody: only your backend sends |
| `public: true` and `authorize` | Everyone | Who it lets in |

- **A channel that isn't in the list is closed.** So the list has every channel of your app. The database sends to them, in a trigger for example, but it doesn't decide who joins.
- **`ub` answers for the user who asks,** as in your routes: `ub.getCurrentUser()`, `ub.hasRole('admin')`, `ub.db.transaction(…)` ([`ub` in Node](../get-started/backend.md#ub-in-node)).
- **Only `true` lets in.** To refuse, answer `false`, or ask for a role: `ub.hasRoleOrThrow('admin')`. The other channels keep working.
- **It is asked again every 30 seconds** for each channel someone is in, and someone it now refuses is out. Keep it to a role or a short query, without calling another service.
- **Compare the id itself,** `id = ${id}`, so that the query uses the table's index, which `'project:' || id = ${channel}` can't. Check first that a uuid is one, as above: PostgreSQL fails on any other text, which is an error, not a refusal.
- **A rule that fails** (a typo in a name), or that takes longer than the backend's `function-timeout-seconds`, is an error, `internal_error`, in the backend's log: not a refusal. Nobody joins meanwhile, and who is already in stays.
- **Names:** letters, digits, `_` and `-`, in parts separated by `:`. `project:*` is `project:42`, not `project:42:chat`, and `user` can't be listed.
- **The first that has the name counts,** as with routes: `room:staff` goes before `room:*`. The backend refuses to start with one that would never be used, or that nobody could join.

### Public channels

With `public: true`, anyone may listen, logged in or not: a live score, a game people watch.

```ts
realtime([
  { name: 'scores', public: true },
  {
    name: 'game:*',
    public: true,
    // Who plays: they send to the game's channel, and the others see them.
    authorize: async (channel, ub) => {
      const players = await ub.db.transaction((sql) => sql`
        SELECT 1 FROM public.players WHERE game_id = ${channel.slice('game:'.length)} AND user_id = ub.user_id()`);
      return players.length > 0;
    },
  },
]),
```

```ts
// The app, with nobody logged in
client.channel('scores').on('goal', (goal: Goal) => show(goal));
```

- **A visitor only listens.** They get what your backend and the players send, and see who is there. What they `send` or `track` is refused: `listen_only` (403), in `channel.onError`.
- **Someone logged in listens too, and sends if `authorize` lets them in.** It is asked when they send or `track`, not when they join: thousands may watch, and someone who starts to play is already in the channel. Without `authorize`, only your backend sends there.
- **A player it refuses later** isn't shown anymore, hears `listen_only`, and keeps listening.
- **Nothing private:** everyone gets each message, and the user id and state of who is there.
- **In the other channels,** a visitor hears `unauthorized` (401). Once they log in, or play as a guest, the app's channels are joined again as that user.
- **The backend logs them** when it starts: `channels without a login: [scores, game:*]`.

### Guests

To play, someone has to be logged in. To let people play without an account, make them guests, with Better Auth's plugin ([how to](../auth/plugins.md#guests)):

```ts
await authClient.signIn.anonymous();
client.channel('room:42').track({ name: 'Guest 12' });
```

A guest is a user: your rule, `onMessage`, `from` and the `user` channel work as for any other. When they sign up or log in, the app's channels are joined again as the new user, and the guest's own connection closes at once.

## Sending from the backend

```sql
-- In a trigger or a function
PERFORM ub.notify_user(NEW.owner_id, 'project_created', jsonb_build_object('id', NEW.id));
PERFORM ub.publish('project:' || NEW.id, 'project_renamed', jsonb_build_object('name', NEW.name));
PERFORM ub.broadcast('room:' || NEW.room_id, 'moved', jsonb_build_object('x', NEW.x, 'y', NEW.y));
```

```ts
// In Node: the same functions (ub in Node: docs/get-started/backend.md)
await ub.notifyUser(project.owner_id, 'project_created', { id: project.id });
await ub.publish(`project:${project.id}`, 'project_renamed', { name: project.name });
await ub.broadcast(`room:${roomId}`, 'moved', { x, y });
```

- **`ub.notifyUser`** is `ub.publish` to a user's own channel.
- **In a transaction, it leaves once the change is saved,** and never if it is undone. A saved message is saved with the change, or not at all.
- **On every backend instance.** Outside a request and a job (a timer), `ub.broadcast` works as it is, and the others in `ub.db.asSystem`: `await ub.db.asSystem(() => ub.publish('scores', 'goal', { by }))` ([why](../get-started/backend.md#ub-in-node)).
- **Small, and safe for everyone in the channel.** Usually an id: the app reads the rest with its own `rpc` call, which answers only what it may see. At most 4 KB.
- **`from` is null:** an app's message always has its user's id there, so none can pretend to be the backend.

### Following a table

A table's changes can go to a channel by themselves, whoever writes in it: a SQL function, Node, a job. One line in a migration:

```sql
SELECT ub.publish_changes('public.moves', 'room:{room_id}', columns => ARRAY['id', 'player_id', 'x', 'y']);
```

```ts
type Move = Pick<Tables<'moves'>, 'id' | 'player_id' | 'x' | 'y'>;

channel.on('moves', ({ change, row }: TableChange<Move>) => {
  if (change === 'delete') moves.delete(row.id);
  else moves.set(row.id, row); // 'insert' or 'update'
});
channel.onJoined(() => loadMoves()); // what was there before
```

- **`{room_id}` is the row's column.** `'user:{owner_id}'` is a user's own channel, and a name without a column gets every row of the table: `'agents'`.
- **The event is the table's name.** The channel's [`authorize`](#channels) decides who is in it, as for any message.
- **Name the columns to send:** everyone in the channel sees them, whatever the table's [policies](../database/database-structure.md#policies-your-choice-and-the-recommended-way). In a card game, not the player's hand. Without `columns`, only the primary key is sent, and the app reads the rest with its own `rpc` call.
- **An update that changes none of them isn't sent.** A row that goes to another channel is a `delete` in the first and an `insert` in the other.
- **Saved,** like `ub.publish`: an app that comes back gets the changes it missed. For what moves many times a second, a cursor, `ub.broadcast` costs less: nothing is written.
- **It never refuses a write.** A row over 4 KB comes with `partial: true`, and only its primary key: the columns of it that you named, or nothing (`{}`) without them, or when the key is too big too. The app then loads its data again. A row whose column is empty, or can't be in a channel's name (a space, an accent), isn't sent.
- **One line for each channel.** The same line with other columns replaces the first; after a column is renamed, write it again. A `TRUNCATE` isn't sent.
- **To stop,** it is a trigger with the channel in its name: `DROP TRIGGER "publish_changes room:{room_id}" ON public.moves;`

### Checking what the app sends: `onMessage`

An app can send anything to a channel it is in, and the others receive it as it is. When it matters (a game, a score), your backend checks it first.

With `onMessage`, what an app sends goes to your code, and to nobody else. The channel gets what your code sends it. A game, where a player can't cheat:

```ts
export const room: RealtimeChannel = {
  name: 'room:*',
  // Who enters the room.
  authorize: async (channel, ub) => {
    const players = await ub.db.transaction((sql) => sql`
      SELECT 1 FROM public.players WHERE room_id = ${channel.slice('room:'.length)} AND user_id = ub.user_id()`);
    return players.length > 0;
  },
  // What a player sends: checked, then sent to the room.
  onMessage: async (channel, event, payload, ub) => {
    if (event !== 'move') throw ApiError.badRequest('unknown_event', `No such event: ${event}`);
    const player = ub.getCurrentUserOrThrow().id;
    const move = Move.safeParse(payload); // nothing has checked it: zod here, or your own check
    if (!move.success) throw ApiError.badRequest('invalid_input', z.prettifyError(move.error));
    const { x, y } = move.data;
    if (!(await canMove(channel, player, x, y))) throw ApiError.badRequest('not_allowed', 'You can\'t go there');
    await ub.broadcast(channel, 'moved', { player, x, y });
  },
};
```

- **The player who sent it gets the answer too,** as everyone in the channel.
- **An error is a route's** (an `ApiError`, `ub.hasRoleOrThrow`, a `RAISE` in SQL): only the app that sent the message receives it, in `channel.onError`, with its code and message. Any other error is `internal_error`, in the backend's log.
- **One after the other,** for each connection: an app's messages keep their order, when you `await`. Keep it short: past the backend's `function-timeout-seconds`, it is an error.
- **`ub` answers for the user who sent it.** The session isn't read again for each message, to stay fast: a logout elsewhere, or a role taken away, counts within 30 seconds in `ub.hasRole`, and at once in SQL.
- **Several backend instances:** the players of a room may be on different ones. Keep what they share in the database, not in a variable.
- **Not for the `user` channel,** between a user's own devices.
- **Or a SQL function,** without `onMessage`: the app calls `client.rpc`, and the function calls `ub.broadcast`.

### Removing someone from a channel

[`authorize`](#channels) is asked again every 30 seconds. To have it asked now, with the change that removes them:

```ts
await ub.db.transaction(async (sql) => {
  await sql`DELETE FROM public.players WHERE room_id = ${roomId} AND user_id = ${userId}`;
  await ub.recheckChannel(`room:${roomId}`, userId);
});
```

In SQL, `PERFORM ub.recheck_channel('room:' || room_id, user_id)`. Without a user, everyone in the channel is checked. Whoever it refuses is out: their app hears it in `channel.onError` (`channel_forbidden`).

## Who is there

Who is in a channel right now ("online", "viewing this document"), with a small state each: a name, a color, a cursor.

```ts
channel.onJoined(() => channel.track({ name: 'Ada' })); // show me to the others
channel.onMembers((members) => showOnline(members));    // [{ key, user, me, state }], after each change
```

- **A member is an app that called `track`,** not a user: with two devices, a user is two members, with the same `user`. `me` is this app itself.
- **`track` again** changes the state; `untrack`, `leave` and a lost connection take the member away. At most 4 KB.
- **Call it in `onJoined`,** as above. The client shows the app again by itself after a lost connection, but forgets the state at each login and logout, so that nobody is shown with another user's name.
- **The state is the app's word.** Only `user` is checked, unless the channel has `presenceState`: run as the user, it returns the state to show, so it can replace what the app says with facts (a role, the account's email, a name read from a table). To show who someone is, do it there: the app may still have the name of the user before.

```ts
{
  name: 'ticket:*',
  authorize: …,
  // "An agent is here" is the role, not the app's word. `state` is what the app sent: nothing has checked it.
  presenceState: (_channel, state, ub) => ({ ...(state as { name?: string }), agent: ub.hasRole('agent') }),
}
```

- **`null` refuses the state** (`presence_forbidden`: the one before stays), and so does a role it asks for (`ub.hasRoleOrThrow`). One that fails refuses it too (`internal_error`, and the backend logs why): the app's state is never shown as sent.
- **In SQL,** who is there is in `ub.presence` (channel, connection, user, state, last seen).
- **No ghosts:** each backend refreshes its members every 20 seconds, and those not seen for 60 seconds (a backend that crashed) are removed, for everyone.

## The app

```ts
const channel = client.channel('room:42'); // connects on first use

channel.on('moved', (payload: Moved, { event, from }) => …); // '*': everything. from: the sender's user id, null for your backend
channel.send('move', { x, y });       // when the user does something: false if not in the channel yet, or the connection is lost
channel.joined;                       // in the channel now

channel.track({ name: 'Ada' });       // show me; channel.untrack() to stop
channel.members;                      // who is there now
channel.onMembers((members, { joins, leaves }) => …);

channel.onJoined(() => …);            // in the channel: the first time, and after a lost connection
channel.onResync(() => reload());     // away too long: something saved may be missing
channel.onError((e) => console.warn(e.code));
channel.leave();                      // the connection closes with the last channel
```

Each `on…` returns a function that removes the handler. `Moved` is a type of yours: nothing checks that what arrives has it.

- **Several parts of an app may ask for the same channel:** each has its own object, and leaves on its own. The channel is joined once.
- **A lost connection comes back by itself** (after 1 second, then twice as long each time, up to 30), with its channels. What was saved meanwhile arrives, in order; what wasn't saved is missed, and so is what the app sent: `send` said `false`.
- **To load data and miss nothing,** load it in `onJoined`: what comes after is sent, and sometimes what was saved just before.
- **`onError`:** refused (`channel_forbidden`, 403) or not logged in (`unauthorized`, 401), the app isn't in the channel and won't be by itself, until `client.channel()` is called again or someone logs in. Something wasn't sent: `payload_too_large` (413), `rate_limited` (429), `listen_only` (403, a [public channel](#public-channels)), and the errors of your `onMessage`.
- **A handler that throws** stops neither the others nor the connection: its error is in the console.
- **Logging out closes the connection, logging in opens it again,** for the channels still there. Another user doesn't get what was saved for the one before. After a logout, the app is back in its [public channels](#public-channels), as a visitor.
- **A token** (token mode, external mode) is sent in the first message, never in the address, and each new one as it comes. One about to expire is refreshed first.
- **The second step:** once passed with Better Auth's client ([`client.authOptions`](../get-started/client.md#logging-in-better-auths-client)), the channels refused for it open.
- **Outside a browser:** Node 22+ has a global `WebSocket`; otherwise pass one with `createClient({ WebSocket })`. `backendUrl` is required there.

## The socket

For an app without `@unobase/client`: `GET /api/realtime/socket`, a WebSocket. JSON text messages, one object each, with a `type`.

```
client → server
  {"type": "auth", "token": "…"}                                   first; without a token: the cookie does it, or a visitor
  {"type": "join", "channel": "room:42", "position": "…"}          position: when coming back
  {"type": "leave", "channel": "room:42"}
  {"type": "send", "channel": "room:42", "event": "move", "payload": {"x": 3}}
  {"type": "track", "channel": "room:42", "state": {"name": "Ada"}}
  {"type": "untrack", "channel": "room:42"}
  {"type": "ping"}                                                 every 25 seconds

server → client
  {"type": "ready", "user": {"id": "…", "email": "…"}, "connection": "<uuid>"}   logged in: joins can start
  {"type": "joined", "channel": "room:42", "presence": [{"key": "<connection>", "user": "<user id>", "state": {…}}], "position": "…"}
  {"type": "message", "channel": "room:42", "event": "moved", "payload": {…}, "from": null, "position": "…"}
  {"type": "presence", "channel": "room:42", "joins": [{"key", "user", "state"}], "leaves": [{"key", "user"}]}
  {"type": "left", "channel": "room:42"}
  {"type": "error", "code": "…", "message": "…", "channel": "…"}   channel when it is about one
  {"type": "authenticated"}                                        a new token was accepted
  {"type": "pong"}
```

- **`ref`:** any client message may carry one (a string of up to 50 characters), given back in its answer.
- **`position`:** where the app is in a channel. A saved message has one, and so does `joined`. Given back in the next `join`, what was saved after it comes first, then `joined`. When it is too old or unknown, `joined` has `"resync": true`: load the data again. Its text is the backend's own: keep it, don't read it.
- **`joined` may come again** without a `position`, with the members at that moment: the backend had lost its database, and missed changes.
- **Members:** apply `leaves` then `joins`, by `key`. The app that tracked gets its own `presence` message: that is the answer to `track`.
- **A visitor,** where there are [public channels](#public-channels): `ready` has `"user": null`. `joined` has `"public": true` in such a channel. A visitor may log in later on the same connection, with `auth` and a token.
- **An app's message** goes to every other connection in the channel, the user's other devices included, or [to your code](#checking-what-the-app-sends-onmessage).
- **Login:** the session cookie counts from your app's own pages only, as everywhere ([deployment.md](../deploy/README.md#b-the-api-on-its-own-origin)). Otherwise the token, in the first message.
- **Errors** (the connection stays open): `unauthorized` (not logged in, or not yet), `invalid_message`, `invalid_channel`, `channel_forbidden`, `listen_only`, `not_joined`, `too_many_channels`, `payload_too_large`, `presence_forbidden`, `rate_limited` (the message is dropped), `internal_error`, and those of your `onMessage`.
- **Closing codes:** `4401` the session ended (logout, expiry, bad token, or no login within 10 seconds), `4403` the user's role [requires two-factor](../auth/two-factor.md#requiring-it) and the session hasn't passed it, `4408` nothing received for 60 seconds, `1001` the backend is stopping, `1011` something failed, such as a token that couldn't be checked, the database being away or slow. A client connects again after anything but `4401` and `4403`.
- **Checked every 30 seconds:** the session, and each channel's `authorize`. A logout closes the connection at once.
- **The same, as JSON Schemas,** in the framework's OpenAPI document: `RealtimeClientMessage`, `RealtimeServerMessage`, `RealtimeErrorCode` ([openapi.md](../database/openapi.md#the-fixed-spec-frameworkpackagesopenapispecopenapiyaml)).

## Limits

| | |
|---|---|
| Channels of an app | 20 |
| A payload, a member's state | 4 KB |
| Messages an app sends | 30 a second. Over it, a `send` is dropped; joining, leaving and `track` wait their turn |
| An app that reads too slowly | Disconnected with 1000 saved messages or 4 MB waiting. It comes back, and gets what was saved at its own pace |
| Connections of a user, or of visitors | No limit |

## Delivery

- **PostgreSQL only:** no Redis, no message broker. Apps never reach it: each backend keeps one connection that listens to it, whatever the number of apps. Several backends work: each listens to the same database.
- **A saved message** is a row in `ub.events`, and `NOTIFY` only wakes the backends: each reads the new rows and sends them to its connections in that channel. It also looks every second, in case a wake-up was missed.
- **What isn't saved** goes at once to the backend's own connections, and to the other backends through `NOTIFY`, which carries it.
- **None skipped, in order:** rows are read in `(tx, id)` order, and only those of finished transactions. A message saved late by a slow transaction is still delivered, in its place. The cost: while a transaction that writes is running, the saved messages of later ones wait for it (usually milliseconds; keep long transactions out of the app's database).
- **After a disconnect,** a restart or a deploy, on any backend: the app gives its position, and what was saved after it is sent first.
- **Kept `realtime.retention-hours`** (24 in the files `unobase init` writes), then deleted, at start and every hour. An app away for longer gets `onResync`.
- **Another database:** positions count one database's transactions. An app whose position is ahead of the database gets `onResync` too: the database was moved by a dump, or restored to an earlier moment. Known limit: once the new database has counted past its position, an app may get what follows without `onResync`.
- **When a backend stops,** it tells its connections (`1001`) and takes its members away; the apps connect to another one.

## Database

Realtime's part of the `ub` schema:

| Object | Purpose |
|---|---|
| `ub.publish()`, `ub.notify_user()` | Send to a channel, or to a user: saved |
| `ub.broadcast()` | Send to a channel: not saved |
| `ub.publish_changes()` | Send the changes of a table to a channel: saved |
| `ub.recheck_channel()` | Ask a channel's `authorize` again now |
| `ub.events` | The saved messages: id, transaction id, channel, event, payload, created at |
| `ub.presence` | Who is there: channel, connection id, user, state, last seen |

`ub.publish()` and `ub.notify_user()` are `SECURITY DEFINER`, so a trigger fired by a request can send; nothing else can write the tables. In the framework's SQL: `framework/packages/core/sql/migrations/V5__create_realtime.sql` (tables) and `R__2_015_realtime_publish.sql` and `R__2_020_realtime_changes.sql` in `framework/packages/core/sql/functions/`. In the demo: `backend/src/channels.ts` (`project:<id>` for its owner, and `room:lobby`, a chat for every logged-in user, shown by their email) and `unobase/db/functions/R__2_070_projects_realtime.sql` (triggers: `project_created` and `project_deleted` to the owner). The helpdesk follows its tables with `ub.publish_changes`.

**Order:** each saved message records its transaction (`tx`, a `xid8`); the backends read them in `(tx, id)` order, only from transactions older than the current snapshot's `xmin` (`pg_snapshot_xmin(pg_current_snapshot())`), and remember the last `(tx, id)` they delivered.

## Infrastructure

- **WebSockets must reach the backend:** the upgrade headers, and `Host` with its port. On a host or a network that blocks them, there is no realtime; everything else works.
- **A proxy in front** (nginx, a CDN): a read timeout above 25 seconds, as the app sends a `ping` that often.
- **Dev servers:** `/api` with `ws: true`, in `proxy.conf.json` for Angular and in `vite.config.ts` for Vite ([client.md](../get-started/client.md)).
- **The `ws` library,** on the same HTTP server as the app. Pass the server to `ub.start(server)` on Hono or Express. Fastify and NestJS supply it automatically.

## Code and tests

The code is in `framework/packages/realtime/src/`: `connections.ts` (the sockets, their channels, messages), `presence.ts` (who is there), `saved.ts` and `position.ts` (saved messages), `rules.ts` (the project's channels and their rules) and `channels.ts` (their names). The app's side is `Channel` in `framework/packages/client/src/realtime.ts`.

| | Where |
|---|---|
| **SQL** | `framework/packages/realtime/test/realtime-sql.it.ts` |
| **Saved messages** | `saved.it.ts`: delivery, coming back on another backend, resync, a database restored while the backend runs, an app that stops reading, order with a slow transaction, rollback, retention |
| **Channels** | `connections.it.ts`: messages between apps and from the backend, on two backends, each channel's rules, `onMessage`, someone removed, errors, login by token and by cookie, logout, limits, a slow database, a backend that stops; members, their changes on both backends, ghosts |
| **Public channels** | `public-channels.it.ts`: what a visitor gets and doesn't, someone who starts to play, a player refused later, logging in and out |
| **Guests** | `guests.it.ts`: a game's room, a rule that knows them, signing up, logging in, leaving, the job that deletes them |
| **The client** | `framework/packages/client/test/channels.test.ts`, and with a real backend `projects/demo/e2e/tests/client/channels.spec.ts` |
| **In the demo** | `projects/demo/e2e/tests/ui/demo.spec.ts`: the project list updates at once, two users in the lobby |
| **In the game** | `projects/game/e2e/tests/`: playing, watching, signing up, cheating |
