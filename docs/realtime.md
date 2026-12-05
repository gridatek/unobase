# Realtime

> Status: step 1 (SQL foundation) is built; the backends don't deliver events yet. See [Implementation order](#implementation-order).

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

- `NOTIFY` only **wakes** the backends; it carries no data. Each backend reads the new rows from `realtime.events` (as the application account) and sends each one to its connected subscribers of that channel. A safety check also runs every few seconds, in case a wake-up was missed.
- **No event skipped:** rows are read in the order of their transaction id, and only from transactions that are finished (below the current snapshot's `xmin`). An event committed late by a slow transaction is still delivered, in order, instead of being passed over.
- **Resume after a disconnect:** each event has an id, sent as the SSE `id:`. On reconnect, the client sends `Last-Event-ID`, and the backend first replays what was missed, then goes live. This covers network drops, backend restarts and deploys, and a client switching to another backend instance.
- **Retention:** events are kept 24 hours (`REALTIME_RETENTION`), then deleted by the backends. A client resuming from further back receives a `resync` event: reload your data.
- **Heartbeat:** a comment line every 25 seconds keeps proxies from closing an idle stream.

### The stream

```
GET /realtime/events?channels=user,project:42
Last-Event-ID: 7f3a…            (on reconnect)

id: 7f3b…
event: project_created
data: {"channel":"user","payload":{"id":"5f0c…"}}
```

- One stream per tab, for all its channels. Subscribing to a new channel reconnects the stream with the new list (resuming from the last id, so nothing is lost meanwhile).
- **Login:** the session cookie or `Authorization: Bearer`. The browser's `EventSource` can't send headers, so the client reads the stream with `fetch` (both modes, one implementation) and handles reconnect and `Last-Event-ID` itself.
- **Logout or expired session:** the stream is closed (the backend re-checks the session regularly and on logout).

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
const stop = client.realtime.on('user', 'project_created', ({ payload }) => reload());
client.realtime.onResync(() => reloadEverything());

// Live channels (WebSocket): opens the socket on first use, shares it.
const room = client.realtime.channel('room:general');
room.on('typing', ({ payload, from }) => showTyping(from));
room.broadcast('typing', { on: true });
room.track({ name: 'Ada' });                  // presence
room.onPresence((members) => showOnline(members));
room.leave();
```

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

- **nginx** (Docker): `/realtime` is forwarded with buffering off (SSE) and the WebSocket upgrade headers, with long read timeouts.
- **Angular dev server:** `/realtime` in `proxy.conf.json`, with WebSocket support.
- **OpenAPI:** both endpoints are in the fixed spec (`text/event-stream`, and the WebSocket upgrade); the messages are described here.

## Implementation order

1. ✅ **SQL foundation:** the `realtime` schema migration (events, presence, publish, notify_user), and in the demo, triggers that notify a project's owner when it is created or deleted, plus `realtime.authorize` for `project:<id>`.
2. **Events (SSE), both backends:** `GET /realtime/events`, the `LISTEN` connection, ordered reading and resume, retention, heartbeats, session checks; nginx and the dev proxy; `client.realtime.on`; tests (unit, integration, E2E on both backends, and a change made through Java delivered by Node). The demo's project list updates live.
3. **Live channels (WebSocket), both backends:** join, leave, broadcast relayed between instances; `client.realtime.channel`; tests.
4. **Presence:** `track`, presence table and expiry; a small demo (who's online in a project).

## To decide

- **Retention:** 24 hours by default?
- **Limits:** channels per connection, connections per user, payload size.
