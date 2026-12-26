# Realtime

> Status: built: events over SSE, live channels and presence over WebSocket.

Clients receive changes as they happen, without polling. Two transports, each for what it does best:

| | **Events** (SSE) | **Live channels** (WebSocket) |
|---|---|---|
| Direction | Server → client | Both directions |
| Stored | Yes: nothing is lost, even after a disconnect or a deploy | No: delivered to whoever is connected now |
| Sent by | Your backend, in the same transaction as the change: `ub.publish` | The app (a website, a phone app, a game), and your backend: `ub.broadcast` |
| For | Data changes, notifications ("your export is ready", "new comment") | A game's moves, chat messages in flight, typing, cursors, who's online (presence) |
| Endpoint | `GET /api/realtime/events` | `GET /api/realtime/socket` |

Requests and answers stay plain HTTP (`/api/rpc`, `/api/auth`, `/api/storage`): status codes, the OpenAPI spec and its contract tests, uploads. Realtime only carries realtime traffic.

See also: [architecture.md](../contributing/architecture.md) · [authentication.md](../auth/authentication.md) · [backend.md](../get-started/backend.md) · [openapi.md](../database/openapi.md) · [client.md](../get-started/client.md)

## Principles

- **Clients only talk to the backend.** PostgreSQL is never reachable from a client; the backend listens to it and relays.
- **Few connections.** A browser tab opens at most **one SSE stream** (all its event subscriptions) and **one WebSocket** (all its live channels), only when used. A backend instance keeps **one dedicated `LISTEN` connection** to PostgreSQL, whatever the number of clients; reads go through the usual pool.
- **No extra infrastructure.** PostgreSQL only: no Redis, no message broker. Several backend instances work, because every instance listens to the same database.
- **The backend decides who receives what,** with a rule you write in SQL or in Node, never the app.

```
browser tab ──1 SSE stream──────► backend instance ──1 LISTEN connection──► PostgreSQL
            ──1 WebSocket───────►                  ──connection pool──────►
            ──HTTP (rpc, auth…)─►
```

## Channels

Every event and live message belongs to a **channel**, a string:

- **`user`**: the logged-in user's own channel. Always allowed. Stored as `user:<user id>`; a client simply subscribes to `user`.
- **Project channels**, named by the project, for example `project:42` or `room:general`.

**Who may subscribe** is decided by a rule the project writes, in SQL or in Node, run as the user. In SQL, a function:

```sql
-- unobase/db/functions/R__…_realtime_authorize.sql
CREATE OR REPLACE FUNCTION ub.realtime_authorize(channel text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN channel LIKE 'project:%' THEN EXISTS (
            SELECT 1 FROM public.projects
            WHERE id = CAST(split_part(channel, ':', 2) AS uuid) AND owner_id = ub.user_id())
        ELSE false
    END
$$;
```

It is a hook of the project ([migrations.md](../database/migrations.md#the-frameworks-sql)): it lives in `ub`, so it is never exposed at `/api/rpc`. In Node, an option of the feature:

```ts
realtime({
  authorize: async (channel, ub) => {
    if (channel === 'admins') return ub.hasRole('admin');
    if (!/^project:[0-9a-f-]{36}$/.test(channel)) return false;
    const found = await ub.db.transaction((sql) => sql`
      SELECT 1 FROM public.projects
      WHERE id = ${channel.split(':')[1]!} AND owner_id = ub.user_id()`);
    return found.length > 0;
  },
}),
```

- **`ub` answers for the user who asks,** as in your routes: `ub.getCurrentUser()`, `ub.hasRole('admin')`, `ub.db.transaction(…)` ([`ub` in Node](../get-started/backend.md#ub-in-node)).
- **Only `true` lets in.** To refuse, answer `false`, or ask for a role: `ub.hasRoleOrThrow('admin')`, `PERFORM ub.has_role_or_throw('admin')` in SQL. The other channels asked for keep working.
- **Without a rule, only `user` is allowed.** `unobase init` doesn't write one: add it when the project has channels of its own.
- **One rule:** with `authorize`, the SQL function is no longer asked. [Remove it](../database/database-structure.md#removing-a-function).
- **It is asked again every 30 seconds** for each open channel, and someone it now refuses is out. Keep it to a role or a short query, without calling another service.
- **A rule that fails** (a typo in a name), or that takes longer than `backend.function-timeout-seconds`, is an error, `internal_error`, in the backend's log: not a refusal.

## Events (SSE)

### Publishing, from SQL

```sql
-- In a trigger or a function: stored with the change, sent after it commits.
PERFORM ub.notify_user(NEW.owner_id, 'project_created', jsonb_build_object('id', NEW.id));
PERFORM ub.publish('project:' || NEW.id, 'project_renamed', jsonb_build_object('name', NEW.name));
```

In Node, the same functions, in the same transaction as the change ([`ub` in Node](../get-started/backend.md#ub-in-node)):

```ts
await ub.notifyUser(project.owner_id, 'project_created', { id: project.id });
await ub.publish(`project:${project.id}`, 'project_renamed', { name: project.name });
```

- `ub.publish(channel, event, payload)` inserts a row into `ub.events` and calls `pg_notify` to wake the backends. `ub.notify_user(user_id, event, payload)` is `publish('user:' || user_id, …)`.
- **Same transaction as the change** (the "outbox" pattern): the change and its event are saved together or not at all, and a rolled-back change notifies nobody.
- Both functions are `SECURITY DEFINER`, so triggers fired by a request can publish; nothing else can write the table.
- **Payload: small and safe for every subscriber of the channel.** Usually an id: the client re-reads through its own `rpc` call, which answers only its own rows. (Payloads over a few KB are refused.)

### Delivery

- `NOTIFY` only **wakes** the backends; it carries no data. Each backend instance reads the new rows from `ub.events` (as the application account, through its pool) and sends each one to its connected subscribers of that channel. It also checks every second, in case a wake-up was missed or a slow transaction held events back.
- **No event skipped, in order:** rows are read in `(tx, id)` order, and only from transactions that are finished (`tx` below the current snapshot's `xmin`). An event committed late by a slow transaction is still delivered, in its place, instead of being passed over. The cost: while a writing transaction runs, events of later transactions wait for it (usually milliseconds; keep long transactions out of the app's database).
- **Resume after a disconnect:** each event's SSE `id:` is a position. On reconnect, the client sends it back as `Last-Event-ID`, and the backend first replays what was missed, then goes live. This covers network drops, backend restarts and deploys, and a client switching to another backend instance (any instance can resume any position).
- **Retention:** events are kept `realtime.retention-hours` (24 in the files `unobase init` writes), then deleted by the backends (at start and every hour, with one hour of margin). A client resuming from further back receives `resync`: reload your data.
- **Another database:** positions count one database's transactions. A client whose position is ahead of the database receives `resync` too: the database was moved to another server by a dump, or restored to an earlier moment. Known limit: an app that comes back only once the new database has counted past its position gets the events after it, without `resync`.
- **Heartbeat:** a comment line every 25 seconds keeps proxies from closing an idle stream, and finds closed connections.

### The stream

```
GET /api/realtime/events?channels=user,project:42
Last-Event-ID: 7301-118-1764930000            (on reconnect)
```

| Answer | When |
|---|---|
| `401 unauthorized` | Not logged in (the session cookie or `Authorization: Bearer`) |
| `400 invalid_channel` | A channel name is malformed (same rule as `ub.publish`), or more than 20 channels |
| `403 two_factor_required` | The user's role [requires two-factor](../auth/two-factor.md#requiring-it), and the session hasn't passed it |
| `403 channel_forbidden` | [The rule](#channels) refused one of the channels (or there is none), or `user:<id>` was asked directly |
| `200 text/event-stream` | The stream, below |

`channels` is a comma-separated list; default `user`. The stream sends:

```
retry: 2000

event: event                                   ← replayed events first (on resume), then live ones
id: 7301-118-1764930000
data: {"channel":"user","event":"project_created","payload":{"id":"5f0c…"}}

event: ready                                   ← caught up: what follows is live
id: 7301-118-1764930000
data: {"channels":["user","project:42"]}

event: resync                                  ← instead of the replay, when Last-Event-ID is too old, invalid or ahead of the database
data: {}

: ping                                         ← every 25 seconds
```

- **Positions** (`id:`) are opaque to clients: `<tx>-<id>-<unix seconds when sent>`. The time tells the backend whether the events after it may have been deleted (older than the retention: `resync`). A position of `<xmin>-0-…` means "everything not finished at that moment".
- **One stream per tab**, for all its channels. Subscribing to another channel reconnects the stream with the new list, from the last position, so nothing is lost meanwhile.
- **Login:** the session cookie or `Authorization: Bearer`. The browser's `EventSource` can't send headers, so the client reads the stream with `fetch` (both modes, one implementation) and handles reconnect and `Last-Event-ID` itself.
- **Logout, expired session, lost access:** the backend closes the stream: right away on logout through the same instance, otherwise at its check every 30 seconds (session still valid, with its second step if the role requires one, every channel still authorized). The client's reconnect then gets `401` or `403` and stops.
- **Slow clients:** a client that falls more than 1000 events behind, or stopped reading, is disconnected; it reconnects and resumes from its last position. What it missed is sent at its own pace, however long.

## Live channels (WebSocket)

For messages that only matter now (typing, cursors, a chat message in flight): not stored, delivered to whoever is in the channel at that moment. A client that is disconnected misses them; for anything that must not be lost, use events.

- **One WebSocket per tab** (`GET /api/realtime/socket`), for all its channels, opened on first use.
- **Same channels, [same rule](#channels):** joining asks it, like an event subscription; `user` (all my connections, on all my devices) is always allowed.
- **Across backend instances:** a broadcast is delivered right away to the instance's own sockets in that channel, and relayed to the other instances through `NOTIFY unobase_realtime_live` (it carries the message, so it is limited to a few KB, below PostgreSQL's 8 KB).
- **An app can send anything** to a channel it joined, and the others receive it as it is. When it matters (a game, a score), [your backend checks it first](#checking-what-the-app-sends-onmessage).
- **Login required.** Browsers: the session cookie, sent when the socket opens (only from your app's pages, as everywhere: [deployment.md](../deploy/README.md#b-the-api-on-its-own-origin)). Other clients: `{"type": "auth", "token": "…"}` as the first message. Never in the URL, which ends up in logs.

### Sending from the backend

```sql
PERFORM ub.broadcast('room:' || NEW.room_id, 'started', jsonb_build_object('round', 1));
```

```ts
await ub.broadcast(`room:${roomId}`, 'started', { round: 1 });
```

- **To everyone in the channel now,** on every backend instance. Nothing is stored: for what nobody may miss, `ub.publish`.
- **In a transaction, it leaves once the change is saved,** and never if it is undone.
- **From anywhere in Node,** a timer too: nobody has to be calling.
- **`from` is null:** an app's message always has its user's id there, so none can pretend to be the backend.
- **To a user's own devices:** ``ub.broadcast(`user:${userId}`, …)``, received on their `user` channel.

### Checking what the app sends: `onMessage`

With `onMessage`, what an app sends goes to your code, and to nobody else. The room gets what your code sends it. A game, where a player can't cheat:

```ts
realtime({
  // Who enters the room.
  authorize: async (channel, ub) => {
    const players = await ub.db.transaction((sql) => sql`
      SELECT 1 FROM public.players WHERE 'room:' || room_id = ${channel} AND user_id = ub.user_id()`);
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
}),
```

- **The player who sent it gets the answer too,** as everyone in the room.
- **An error is a route's** (an `ApiError`, `ub.hasRoleOrThrow`, a `RAISE` in SQL): only the app that sent the message receives it, in `room.onError`, with its code and message. Any other error is `internal_error`, in the backend's log.
- **One after the other,** for each connection: an app's messages keep their order, when you `await`. Keep it short: past `backend.function-timeout-seconds`, it is an error.
- **`ub` answers for the user who sent it.** The session isn't read again for each message, to stay fast: a logout elsewhere, or a role taken away, counts within 30 seconds in `ub.hasRole`, and at once in SQL.
- **Several backend instances:** the players of a room may be on different ones. Keep what they share in the database, not in a variable.
- **Not for the `user` channel,** between a user's own devices.
- **In SQL,** there is no such function: the app calls `client.rpc`, and the function calls `ub.broadcast`.

### Removing someone from a channel

[The rule](#channels) is asked again every 30 seconds. To have it asked now, with the change that removes them:

```ts
await ub.db.transaction(async (sql) => {
  await sql`DELETE FROM public.players WHERE room_id = ${roomId} AND user_id = ${userId}`;
  await ub.recheckChannel(`room:${roomId}`, userId);
});
```

In SQL, `PERFORM ub.recheck_channel('room:' || room_id, user_id)`. Without a user, everyone in the channel is checked. Whoever the rule refuses is out (`channel_forbidden`), and their [events](#events-sse) of this channel stop too.

### Messages

JSON text messages, one object each, with a `type`. Any client message may carry a `ref` (a string of up to 50 characters), echoed in the answer to it (`joined`, `left`, `error`), to match them.

```
client → server
  {"type": "auth", "token": "…"}                                  token clients, first
  {"type": "join", "channel": "room:lobby"}
  {"type": "leave", "channel": "room:lobby"}
  {"type": "broadcast", "channel": "room:lobby", "event": "typing", "payload": {"on": true}}
  {"type": "track", "channel": "room:lobby", "state": {"name": "Ada"}}   presence: I'm here, with this state
  {"type": "untrack", "channel": "room:lobby"}
  {"type": "ping"}                                                 every 25 seconds

server → client
  {"type": "ready", "user": {"id": "…", "email": "…"}, "connection": "<uuid>"}   logged in: joins can start
  {"type": "joined", "channel": "room:lobby", "presence": [{"key": "<connection>", "user": "<user id>", "state": {…}}]}
  {"type": "presence", "channel": "room:lobby", "joins": [{"key", "user", "state"}], "leaves": [{"key", "user"}]}
  {"type": "left", "channel": "room:lobby"}
  {"type": "broadcast", "channel": "room:lobby", "event": "typing", "payload": {"on": true}, "from": "<user id>"}   null: the backend
  {"type": "error", "code": "…", "message": "…", "channel": "…"}   channel when it is about one
  {"type": "pong"}
```

- **An app's broadcasts** go to every other connection in the channel (or [to your code](#checking-what-the-app-sends-onmessage)), on every instance, including the sender's other tabs and devices, but not back to the sending connection. Only a connection that joined the channel may broadcast to it. `event` follows the same rule as event names in SQL; `payload` is any JSON of at most 4 KB.
- **The messages and their codes** are in the framework's OpenAPI document, as JSON Schemas: `LiveClientMessage`, `LiveServerMessage`, `LiveErrorCode` ([openapi.md](../database/openapi.md#the-fixed-spec-frameworkpackagesopenapispecopenapiyaml)).
- **Errors** (the socket stays open): `unauthorized` (not logged in yet), `invalid_message`, `invalid_channel`, `channel_forbidden`, `not_joined`, `too_many_channels` (20 per socket), `payload_too_large`, `presence_forbidden` (the project's rule refused the state), `rate_limited` (more than 30 messages in a second: the message is dropped), `internal_error`, and those of your `onMessage`.
- **Closing codes:** `4401` the session ended (logout, expiry, bad token, or no login within 10 seconds), `4403` the user's role [requires two-factor](../auth/two-factor.md#requiring-it) and the session hasn't passed it, `4408` nothing received for 60 seconds, `1001` the backend is stopping. A client reconnects after anything but `4401` and `4403`.
- **Checks at each `join` and `track`, and every 30 seconds:** the session is still valid (otherwise `4401`, or `4403` without the second step its role requires), and each channel is still allowed (otherwise `error channel_forbidden` for that channel, which is left). Logout through the same instance closes the socket right away.
- **Slow clients:** a connection that can't keep up (messages pile up) is closed; it reconnects.
- **A slow database:** with 30 messages of a connection waiting, the backend stops reading it until they are handled: the rest waits at the client.

### Presence

Who is in a channel right now ("online", "viewing this document"), with a small state each (a name, a color, a cursor).

- **Members are connections that tracked:** `track` (in a joined channel) adds the connection, or replaces its state; `untrack`, `leave` and closing remove it. The key of a member is its connection id (`ready.connection`): a user with two tabs is two members, grouped by `user` if needed.
- **`joined` carries the members** at that moment; then each change comes as a `presence` message to every connection in the channel, on every instance, the one that tracked included (that's the confirmation: `track` has no other answer). A client applies `leaves` then `joins` by key; the same key in `joins` replaces the state. `joined` may come again, with the members at that moment: the backend had lost its connection to PostgreSQL, and missed changes.
- **State:** any JSON of at most 4 KB, like a broadcast payload. Tracking counts in the rate limit.
- **Checked state:** the state is what the app sends, unless the project writes a rule for it, in SQL or in Node. Run as the user at each `track`, it returns the state to store and announce, so it can replace what the app says with checked facts (a role, a name read from a table); `null` refuses it (`presence_forbidden`, the member's state before stays), and so does a role it asks for (`ub.hasRoleOrThrow`). A rule that fails, such as one calling a function that doesn't exist or a SQL one written with other arguments, refuses it too (`internal_error`, and the backend logs why): the app's state is never taken as sent while there is a rule. Its result is at most 4 KB too. Without a rule, nothing tells a member's state from what any app could send: only its `user` is checked.

```sql
-- unobase/db/functions/R__…_realtime_presence_state.sql: "an agent is here" is the role, not the app's word
CREATE OR REPLACE FUNCTION ub.realtime_presence_state(channel text, state jsonb) RETURNS jsonb
LANGUAGE sql STABLE AS $$
    SELECT state || jsonb_build_object('agent', ub.has_role('agent'))
$$;
```

```ts
// In Node, in its place. `state` is what the app sent: nothing has checked it.
realtime({
  presenceState: (_channel, state, ub) => ({ ...(state as { name?: string }), agent: ub.hasRole('agent') }),
}),
```

- **Stored in `ub.presence`** (channel, connection, user, state, last seen), so a joining connection gets the members of every instance, and SQL can read who is online.
- **No ghosts:** each instance refreshes the last seen of its members every 20 seconds; any instance removes members not seen for 60 seconds (a backend that crashed, or lost the database) and announces them as leaves. A member removed that way while its connection is still alive is added back (and announced) at its instance's next refresh. A backend that stops removes its members first.
- **Rechecks:** a connection that loses a channel (authorization, session) leaves its presence there too.

## Client

```ts
// Events (SSE): opens the stream on first use, shares it, resumes after a disconnect.
const stop = client.realtime.on('user', 'project_created', ({ payload }) => reload());   // '*' for every event
client.realtime.onResync(() => reloadEverything());   // away too long: events may be missing
client.realtime.onError((e) => console.warn(e.code)); // 401, 403 or 400: stopped, won't retry by itself
stop();                                                // the stream closes with the last handler

// Live channels (WebSocket): opens the socket on first use, shares it.
const room = client.realtime.channel('room:lobby');
room.on('typing', ({ payload, from }) => showTyping(from));   // from: the sender's user id, null for your backend
room.broadcast('typing', { on: true });   // false when not joined yet (or disconnected): not queued
room.onError((e) => console.warn(e.code)); // channel_forbidden (403), payload_too_large (413), rate_limited (429), yours
room.leave();                              // the socket closes with the last channel
room.track({ name: 'Ada' });               // presence: kept, sent again after a reconnect; room.untrack() to stop
room.onPresence((members) => showOnline(members));   // [{ key, user, state }], after each change
room.presence;                             // the members now; client.realtime.connectionId is my own key
```

Events:

- **One stream** for all the channels with a handler; adding or removing a channel reconnects it with the new list, from the last position.
- **Reconnects** after a network error or when the backend ends the stream (1 s, then doubling up to 30 s), with `Last-Event-ID`: missed events are replayed. So it does after a minute without anything, not even a ping: the connection is dead (another network, a computer that slept).
- **A handler that throws** stops neither the others nor the stream: its error is in the console. Its event isn't sent again. The same for live channels.
- **Sessions:** logging out closes the stream; logging in reopens it for the handlers still registered (from now, not from the old position). Cookie mode and token mode work the same (the stream is read with `fetch`).

Live channels:

- **One socket** for all the channels; joined once the backend answers `ready`, and joined again after a reconnect (1 s, then doubling up to 30 s). A refused channel isn't joined again until `channel()` is called again.
- **Login:** cookie mode relies on the cookie; token mode sends `auth` first. Logging out closes the socket; logging in reopens it. In external mode, an access token about to expire is refreshed first. A `4401` or `4403` close stops it and reaches `client.realtime.onError` (`unauthorized`, `two_factor_required`).
- **The second step:** once passed with Better Auth's client ([`client.authOptions`](../get-started/client.md#logging-in-better-auths-client)), what was refused for it opens, the socket and the stream.
- **Heartbeat:** a `ping` every 25 seconds; no `pong` within 10 seconds means the connection is dead: it reconnects.
- **Presence:** the members are replaced at each join and cleared while disconnected (`onPresence` is called with the empty list), so they are never stale.
- **Outside a browser:** Node 22+ has a global `WebSocket`; otherwise pass one with `createClient({ WebSocket })`. `backendUrl` is required there.

## Database

Realtime's part of the `ub` schema:

| Object | Purpose |
|---|---|
| `ub.events` | Stored events: id, transaction id, channel, event, payload, created at |
| `ub.presence` | Live channel presence: channel, connection id, user, state, last seen |
| `ub.publish()`, `ub.notify_user()` | Publish an event from SQL (`SECURITY DEFINER`) |
| `ub.broadcast()` | Send a message to a live channel, not stored |
| `ub.recheck_channel()` | Ask the rule of a channel again now |
| `ub.realtime_authorize()` | Written by the project, unless its rule is in Node: who may subscribe to which channel |
| `ub.realtime_presence_state()` | Written by the project, if it wants, unless its rule is in Node: the presence state to store, from what the app sent, or `null` to refuse it |

In the framework's SQL: `framework/packages/core/sql/migrations/V5__create_realtime.sql` (tables) and `framework/packages/core/sql/functions/R__2_015_realtime_publish.sql` (publishing). In the demo's `unobase/db/functions/`: `R__2_060_realtime_authorize.sql` (`project:<id>` for the projects I can see, and `room:lobby`, a live chat room for every logged-in user) and `R__2_070_projects_realtime.sql` (triggers: `project_created` and `project_deleted` to the owner, `project_deleted` to `project:<id>`). The `afterMigrate` callback reserves `ub`'s tables to the application account. Tests: `framework/packages/realtime/test/realtime-sql.it.ts`.

**Order:** each event records its transaction (`tx`, a `xid8`); the backends read events in `(tx, id)` order, only from transactions older than the current snapshot's `xmin` (`pg_snapshot_xmin(pg_current_snapshot())`), and remember the last `(tx, id)` they delivered.

## Infrastructure

- **HTTP/2 for the browser**, which HTTPS hosts and proxies usually have (nginx: `http2 on;`). Over HTTP/1.1 a browser opens at most 6 connections to a site, and each tab's events stream holds one: with 6 tabs open, the site no longer answers.
- **A proxy in front of the backend** (nginx, a CDN): `/api/realtime/events` needs buffering off and a long read timeout (the backend sends a comment every 25 seconds); `/api/realtime/socket` the WebSocket upgrade headers and `Host` with its port. The dev server (`proxy.conf.json`, `ws: true`) and CI's `tools/serve-frontend.ts` forward both.
- **Angular dev server:** `/api` in `proxy.conf.json`, with `ws: true`.
- **OpenAPI:** `GET /api/realtime/events` is in the fixed spec (`text/event-stream`, and its error answers), and `GET /api/realtime/socket` (the upgrade). [The messages](#messages) are JSON Schemas there.
- **Live channels:** the `ws` library, on the same HTTP server as the app. Pass the server to `ub.start(server)` on Hono or Express. Fastify and NestJS supply it automatically.

## Limits

20 channels per stream and per socket, payloads of 4 KB, 1000 events of backlog per client. Connections per user are not limited.

## Code and tests

The code is in `framework/packages/realtime/src/`: `hub.ts`, `routes.ts` and `position.ts` (events), `live.ts` (live channels and presence), `rules.ts` (the project's rules, in Node or SQL) and `channels.ts` (both).

| | Integration (`framework/packages/realtime/test/`) | E2E (`projects/demo/e2e/tests/`) |
|---|---|---|
| **SQL** | `realtime-sql.it.ts` | |
| **Events** | `realtime.it.ts`: delivery, channels, resume on another instance, resync, a client that stops reading, order with a slow transaction, rollback, logout, retention | `api/realtime.spec.ts` (statuses checked against the spec, the raw stream through the frontend's server), `client/realtime.spec.ts` (one stream, reconnect and replay, errors, logout) |
| **Live channels and presence** | `live.it.ts`: broadcast, relay between instances, messages from the backend, `onMessage`, someone removed, authorization in SQL and in Node, errors, login by token and by cookie, logout, rate limit; members, their changes on both instances, ghosts removed, members sent again after a lost connection | `client/live.spec.ts` (broadcast, refused channels, presence, reconnect, logout) |
| **In the demo** | | `ui/demo.spec.ts`: the project list updates live, two users in the lobby |
