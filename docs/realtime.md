# Realtime

> Status: events over SSE are built (steps 1 and 2); live channels over WebSocket are not yet. See [Implementation order](#implementation-order).

Clients receive changes as they happen, without polling. Two transports, each for what it does best:

| | **Events** (SSE) | **Live channels** (WebSocket) |
|---|---|---|
| Direction | Server → client | Both directions |
| Stored | Yes: nothing is lost, even after a disconnect or a deploy | No: delivered to whoever is connected now |
| Sent by | SQL: a trigger or a function, in the same transaction as the change | Clients (and the backend) |
| For | Data changes, notifications ("your export is ready", "new comment") | Chat messages in flight, typing, cursors, who's online (presence) |
| Endpoint | `GET /realtime/events` | `GET /realtime/socket` |

Requests and answers stay plain HTTP (`/rpc`, `/auth`, `/storage`): status codes, the OpenAPI spec and its contract tests, uploads. Realtime only carries realtime traffic.

See also: [architecture.md](architecture.md) · [authentication.md](authentication.md) · [backend-node.md](backend-node.md) · [openapi.md](openapi.md) · [client.md](client.md)

## Principles

- **Clients only talk to the backend.** PostgreSQL is never reachable from a client; the backend listens to it and relays.
- **Few connections.** A browser tab opens at most **one SSE stream** (all its event subscriptions) and **one WebSocket** (all its live channels), only when used. A backend instance keeps **one dedicated `LISTEN` connection** to PostgreSQL, whatever the number of clients; reads go through the usual pool.
- **The same in both backends.** Java and Node implement the same endpoints, messages and SQL; the E2E tests run against both, and a change made through one is delivered by the other.
- **No extra infrastructure.** PostgreSQL only: no Redis, no message broker. Several backend instances work, because every instance listens to the same database.
- **Security in SQL.** Who receives what is decided by SQL, like the rest of the access rules (RLS, grants).

```
browser tab ──1 SSE stream──────► backend instance ──1 LISTEN connection──► PostgreSQL
            ──1 WebSocket───────►                  ──connection pool──────►
            ──HTTP (rpc, auth…)─►
```

## Channels

Every event and live message belongs to a **channel**, a string:

- **`user`**: the logged-in user's own channel. Always allowed. Stored as `user:<user id>`; a client simply subscribes to `user`.
- **Project channels**, named by the project, for example `project:42` or `room:general`.

**Who may subscribe** is decided by a SQL function the project writes, run as the user (same role and `app.user_id` as an RPC call, so RLS applies):

```sql
-- db/functions/R__…_realtime_authorize.sql
CREATE OR REPLACE FUNCTION realtime.authorize(channel text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN channel LIKE 'project:%' THEN EXISTS (
            SELECT 1 FROM private.projects WHERE id = CAST(split_part(channel, ':', 2) AS uuid))  -- RLS: mine only
        ELSE false
    END
$$;
```

Without this function, only `user` is allowed. It lives in the `realtime` schema, so it is never exposed at `/rpc`. A subscription is checked when it starts; a refused channel answers an error, the others keep working.

## Events (SSE)

### Publishing, from SQL

```sql
-- In a trigger or a function: stored with the change, sent after it commits.
PERFORM realtime.notify_user(NEW.owner_id, 'project_created', jsonb_build_object('id', NEW.id));
PERFORM realtime.publish('project:' || NEW.id, 'project_renamed', jsonb_build_object('name', NEW.name));
```

- `realtime.publish(channel, event, payload)` inserts a row into `realtime.events` and calls `pg_notify` to wake the backends. `realtime.notify_user(user_id, event, payload)` is `publish('user:' || user_id, …)`.
- **Same transaction as the change** (the "outbox" pattern): the change and its event are saved together or not at all, and a rolled-back change notifies nobody.
- Both functions are `SECURITY DEFINER`, so triggers fired by `anon` / `authenticated` can publish; nothing else can write the table.
- **Payload: small and safe for every subscriber of the channel.** Usually an id: the client re-reads through its own `rpc` call, where RLS applies. (Payloads over a few KB are refused.)

### Delivery

- `NOTIFY` only **wakes** the backends; it carries no data. Each backend instance reads the new rows from `realtime.events` (as the application account, through its pool) and sends each one to its connected subscribers of that channel. It also checks every second, in case a wake-up was missed or a slow transaction held events back.
- **No event skipped, in order:** rows are read in `(tx, id)` order, and only from transactions that are finished (`tx` below the current snapshot's `xmin`). An event committed late by a slow transaction is still delivered, in its place, instead of being passed over. The cost: while a writing transaction runs, events of later transactions wait for it (usually milliseconds; keep long transactions out of the app's database).
- **Resume after a disconnect:** each event's SSE `id:` is a position. On reconnect, the client sends it back as `Last-Event-ID`, and the backend first replays what was missed, then goes live. This covers network drops, backend restarts and deploys, and a client switching to another backend instance (any instance can resume any position).
- **Retention:** events are kept `REALTIME_RETENTION_HOURS` (default 24), then deleted by the backends (every hour, with one hour of margin). A client resuming from further back receives `resync`: reload your data.
- **Heartbeat:** a comment line every 25 seconds keeps proxies from closing an idle stream, and finds closed connections.

### The stream

```
GET /realtime/events?channels=user,project:42
Last-Event-ID: 7301-118-1764930000            (on reconnect)
```

| Answer | When |
|---|---|
| `401 unauthorized` | Not logged in (the session cookie or `Authorization: Bearer`) |
| `400 invalid_channel` | A channel name is malformed (same rule as `realtime.publish`), or more than 20 channels |
| `403 channel_forbidden` | `realtime.authorize(channel)` didn't return true for one of the channels (or isn't defined), or `user:<id>` was asked directly |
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

event: resync                                  ← instead of the replay, when Last-Event-ID is too old or invalid
data: {}

: ping                                         ← every 25 seconds
```

- **Positions** (`id:`) are opaque to clients: `<tx>-<id>-<unix seconds when sent>`. The time tells the backend whether the events after it may have been deleted (older than the retention: `resync`). A position of `<xmin>-0-…` means "everything not finished at that moment".
- **One stream per tab**, for all its channels. Subscribing to another channel reconnects the stream with the new list, from the last position, so nothing is lost meanwhile.
- **Login:** the session cookie or `Authorization: Bearer`. The browser's `EventSource` can't send headers, so the client reads the stream with `fetch` (both modes, one implementation) and handles reconnect and `Last-Event-ID` itself.
- **Logout, expired session, lost access:** the backend closes the stream: right away on logout through the same instance, otherwise at its check every 30 seconds (session still valid, every channel still authorized). The client's reconnect then gets `401` or `403` and stops.
- **Slow clients:** a client that falls more than 1000 events behind is disconnected; it reconnects and resumes from its last position.

## Live channels (WebSocket)

For messages that only matter now: not stored, delivered to whoever is in the channel.

- **One WebSocket per tab** (`GET /realtime/socket`), for all its channels.
- **Messages:** JSON, one format.

```
client → server:  join {channel}  leave {channel}
                  broadcast {channel, event, payload}
                  presence {channel, state}            (who I am / what I'm doing)
                  ping
server → client:  joined {channel, presence: [...]}
                  broadcast {channel, event, payload, from}
                  presence {channel, joins: [...], leaves: [...]}
                  error {code, message, channel?}
                  pong
```

- **Same channels, same rule:** joining runs `realtime.authorize(channel)`, like an event subscription.
- **Across backend instances:** a broadcast is relayed through `NOTIFY`, so every instance delivers it to its own sockets in that channel. (Payload limit: a few KB, below PostgreSQL's 8 KB.)
- **Presence that survives a crash:** each connection's state is kept in `realtime.presence` (channel, connection, user, state, last seen), updated by heartbeats; entries not seen for a while are removed, so a backend that crashes doesn't leave ghosts.
- **Login:** the session cookie when the WebSocket opens (browsers), or a token in the first message (other clients); never in the URL, which ends up in logs.
- **Robust connection:** heartbeats both ways, automatic reconnect with increasing delays, channels re-joined after a reconnect. Logout or an expired session closes the socket.

## Client

```ts
// Events (SSE): opens the stream on first use, shares it, resumes after a disconnect.
const stop = client.realtime.on('user', 'project_created', ({ payload }) => reload());   // '*' for every event
client.realtime.onResync(() => reloadEverything());   // away too long: events may be missing
client.realtime.onError((e) => console.warn(e.code)); // 401, 403 or 400: stopped, won't retry by itself
stop();                                                // the stream closes with the last handler

// Live channels (WebSocket): opens the socket on first use, shares it.
const room = client.realtime.channel('room:general');
room.on('typing', ({ payload, from }) => showTyping(from));
room.broadcast('typing', { on: true });
room.track({ name: 'Ada' });                  // presence
room.onPresence((members) => showOnline(members));
room.leave();
```

- **One stream** for all the channels with a handler; adding or removing a channel reconnects it with the new list, from the last position.
- **Reconnects** after a network error or when the backend ends the stream (1 s, then doubling up to 30 s), with `Last-Event-ID`: missed events are replayed.
- **Sessions:** logging out closes the stream; logging in reopens it for the handlers still registered (from now, not from the old position). Cookie mode and token mode work the same (the stream is read with `fetch`).

## Database

Realtime adds a `realtime` schema to each project's database (a migration of the project, like the auth tables):

| Object | Purpose |
|---|---|
| `realtime.events` | Stored events: id, transaction id, channel, event, payload, created at |
| `realtime.presence` | Live channel presence: channel, connection id, user, state, last seen |
| `realtime.publish()`, `realtime.notify_user()` | Publish an event from SQL (`SECURITY DEFINER`) |
| `realtime.authorize()` | Written by the project: who may subscribe to which channel |

In the demo: `db/migrations/V5__create_realtime.sql` (tables), `db/functions/R__1_015_realtime_publish.sql` (publishing), `R__1_060_realtime_authorize.sql` (`project:<id>` for the projects I can see) and `R__1_070_projects_realtime.sql` (triggers: `project_created` and `project_deleted` to the owner, `project_deleted` to `project:<id>`). The `afterMigrate` callback reserves the schema to the application account, like `auth` and `storage`. Tests: `framework/backend-node/test/realtime-sql.it.ts`.

**Order:** each event records its transaction (`tx`, a `xid8`); the backends read events in `(tx, id)` order, only from transactions older than the current snapshot's `xmin` (`pg_snapshot_xmin(pg_current_snapshot())`), and remember the last `(tx, id)` they delivered.

## Infrastructure

- **nginx** (Docker, `projects/demo/frontend/nginx.conf`): `/realtime/events` is forwarded with buffering off and a one-hour read timeout (the backend sends a comment every 25 seconds). The WebSocket upgrade headers come with step 3.
- **Angular dev server:** `/realtime` in `proxy.conf.json`.
- **OpenAPI:** `GET /realtime/events` is in the fixed spec (`text/event-stream`, and its error answers); the messages are described here. The WebSocket endpoint comes with step 3.
- **Java:** each stream has a virtual thread that writes to the client, so a slow client never holds up the others. The `LISTEN` connection is taken from the pool for the life of the backend. Async dispatches are allowed by the security rules (the end of a stream).
- **A database without the realtime migration:** the backends log a warning at startup and answer `404` on `/realtime/events`.

## Implementation order

1. ✅ **SQL foundation:** the `realtime` schema migration (events, presence, publish, notify_user), and in the demo, triggers that notify a project's owner when it is created or deleted, plus `realtime.authorize` for `project:<id>`.
2. ✅ **Events (SSE), both backends:** `GET /realtime/events`, the `LISTEN` connection, ordered reading and resume, retention, heartbeats, session checks; nginx and the dev proxy; `client.realtime.on`; tests. The demo's project list updates live.
   - Code: `framework/backend-node/src/realtime/` (hub, route, positions) and `framework/backend-java/src/main/java/dev/unobase/starter/realtime/` (the same three).
   - Tests: `framework/backend-node/test/realtime.test.ts` and `realtime.it.ts` (delivery, channels, resume on another instance, resync, order with a slow transaction, rollback, logout, retention); E2E on both backends in `projects/demo/e2e/tests/api/realtime.spec.ts` (statuses checked against the spec, the raw stream through nginx), `tests/client/realtime.spec.ts` (the client: one stream, reconnect and replay, errors, logout) and `tests/ui/demo.spec.ts` (the project list updates live).
3. **Live channels (WebSocket), both backends:** join, leave, broadcast relayed between instances; `client.realtime.channel`; tests.
4. **Presence:** `track`, presence table and expiry; a small demo (who's online in a project).

## To decide

- **Limits:** set for now: 20 channels per stream, payloads of 4 KB, 1000 events of backlog per client. Connections per user are not limited yet.
