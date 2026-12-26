import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';

import type { CurrentUser, Db, UnobaseConfig } from '@unobase/core';
import { callerState, cookieCounts, errorJson, type FoundSession, logError, type RequestState, sessionKey, type Sessions } from '@unobase/core/internal';
import { type WebSocket, WebSocketServer } from 'ws';

import {
  isValidChannel,
  isValidEvent,
  MAX_CHANNELS,
  MAX_PAYLOAD_BYTES,
  storedChannel,
} from './channels.ts';
import { formatPosition } from './position.ts';
import type { ChannelRules } from './rules.ts';
import type { SavedMessages, Subscriber } from './saved.ts';

/** The notification that relays what isn't saved between backend instances (it carries the message). */
const LIVE_CHANNEL = 'unobase_realtime_live';
const SOCKET_PATH = '/api/realtime/socket';

/** Closing codes (docs/features/realtime.md, "The socket"). */
const CLOSE_UNAUTHORIZED = 4401;
/** The user's role requires a second step that the session hasn't passed (docs/auth/two-factor.md, "Requiring it"). */
const CLOSE_TWO_FACTOR = 4403;
const TWO_FACTOR_REASON = 'Your role requires two-factor authentication';
const CLOSE_IDLE = 4408;
/** The server can't go on with this connection (WebSocket's own code): the client connects again. */
const CLOSE_ERROR = 1011;

const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_MESSAGES_PER_SECOND = 30;
/** What says where the app is, and as whom: over the limit, it waits its turn, where another message is dropped. */
const TAKES_TURNS: ReadonlySet<unknown> = new Set(['join', 'leave', 'track', 'untrack']);
/** With this many messages waiting for the database, a connection isn't read further: the rest waits at the client. */
const MAX_WAITING = 30;
/** A connection with this much unsent data is too slow: closed (it reconnects). More than a batch of saved messages. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/** Time to say goodbye, when the backend stops: an app that is asleep would hold it up. */
const GOODBYE_MS = 1000;

export interface ConnectionsTiming {
  /** Time to log in with an `auth` message. */
  authMs?: number;
  /** A connection that sent nothing for this long is closed (clients ping every 25 seconds). */
  idleMs?: number;
  /** How often sessions and channels are checked again. */
  checkMs?: number;
  /** How often this instance refreshes its presence members; members not seen for 3 times this are removed. */
  presenceMs?: number;
}

/** A presence member (docs/features/realtime.md, "Who is there"): a connection that tracked, with its state. */
interface Member {
  key: string;
  user: string;
  state: unknown;
}

type Leave = Omit<Member, 'state'>;

/**
 * Relayed through NOTIFY to the other instances (short keys: the payload limit is 8000 bytes): a message, or a
 * presence change (`t: 'p'`). `i` is the sending instance, which already delivered it to its own connections; none for
 * `ub.broadcast()`, which has no sender either (`f` is null).
 */
type Relay =
  | { i?: string; t?: undefined; c: string; e: string; p: unknown; f: string | null }
  | { i: string; t: 'p'; c: string; j: Member[]; l: Leave[] };

/** Below PostgreSQL's 8000 bytes, with room for the rest of the relay. */
const MAX_RELAY_BYTES = 7000;

/** A channel a connection is in. */
interface JoinedChannel {
  /** The name the client used. */
  readonly name: string;
  /** Its part of the saved messages. */
  readonly saved: Subscriber;
  /** The project's rule let the user in: they may send, and be shown. In a public channel, the others only listen. */
  allowed: boolean;
}

class Connection {
  readonly id = randomUUID();
  /** Who is calling, as of the session's last check. */
  caller: RequestState = callerState(null);
  /** Said that nobody is logged in, where there are public channels. */
  visitor = false;
  token: string | null = null;
  tokenHash: string | null = null;
  /** By their stored names. */
  readonly channels = new Map<string, JoinedChannel>();
  /** Stored channel name → presence state, for the channels it tracked. */
  readonly tracked = new Map<string, unknown>();
  lastSeen = Date.now();
  windowStart = 0;
  windowCount = 0;
  /** Messages are handled one after the other, in order (some wait for the database), but `ping`, answered at once. */
  queue: Promise<void> = Promise.resolve();
  waiting = 0;
  readonly ws: WebSocket;

  constructor(ws: WebSocket) {
    this.ws = ws;
  }

  get user(): CurrentUser | null {
    return this.caller.user;
  }

  send(message: object): void {
    if (this.ws.readyState !== this.ws.OPEN) return;
    if (this.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.ws.terminate(); // too slow: it reconnects
      return;
    }
    this.ws.send(JSON.stringify(message));
  }

  /** Resolves when everything sent has left for the client (a ping's turn comes after it), or the client is gone. */
  drained(): Promise<void> {
    return new Promise((resolve) => this.ws.ping('', false, () => resolve()));
  }

  /** One more message: whether that is too many in a second. */
  counts(): boolean {
    const now = Date.now();
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    return ++this.windowCount > MAX_MESSAGES_PER_SECOND;
  }

  close(code: number, reason: string): void {
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) {
      this.ws.close(code, reason);
    }
  }
}

/**
 * The connections of this backend instance, docs/features/realtime.md: each app's one connection, a WebSocket, and the channels
 * it joined. What an app or `ub.broadcast()` sends isn't saved: it goes right away to this instance's connections, and to
 * the other instances through NOTIFY. What `ub.publish()` saved comes from {@link SavedMessages}.
 */
export class Connections {
  readonly #db: Db;
  readonly #sessions: Sessions;
  readonly #config: UnobaseConfig;
  readonly #rules: ChannelRules;
  readonly #saved: SavedMessages;
  readonly #authMs: number;
  readonly #idleMs: number;
  readonly #checkMs: number;
  readonly #presenceMs: number;
  readonly #instance = randomUUID();
  readonly #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  readonly #connections = new Set<Connection>();
  readonly #byChannel = new Map<string, Set<Connection>>();
  #timers: NodeJS.Timeout[] = [];
  #unlisten: (() => Promise<void>) | undefined;
  #detach?: () => void;

  constructor(
    db: Db,
    sessions: Sessions,
    config: UnobaseConfig,
    rules: ChannelRules,
    saved: SavedMessages,
    timing: ConnectionsTiming = {},
  ) {
    this.#db = db;
    this.#sessions = sessions;
    this.#config = config;
    this.#rules = rules;
    this.#saved = saved;
    this.#authMs = timing.authMs ?? 10_000;
    this.#idleMs = timing.idleMs ?? 60_000;
    this.#checkMs = timing.checkMs ?? 30_000;
    this.#presenceMs = timing.presenceMs ?? 20_000;
  }

  /** Accepts WebSocket upgrades on `/api/realtime/socket`; leave other paths to the application's upgrade listeners. */
  attach(server: Server): void {
    const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (request.url ?? '').split('?')[0];
      if (path !== SOCKET_PATH) {
        if (server.listenerCount('upgrade') > 1) return;
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      this.#wss.handleUpgrade(request, socket, head, (ws) => this.#open(ws, request));
    };
    server.on('upgrade', upgrade);
    this.#detach = () => server.off('upgrade', upgrade);
  }

  async start(): Promise<void> {
    const listener = await this.#db.sql.listen(
      LIVE_CHANNEL,
      (payload) => this.#relayed(payload),
      // Also called after the dedicated connection reconnects: the other instances' changes were missed meanwhile.
      () => void this.#sendMembers(),
    );
    this.#unlisten = () => listener.unlisten();
    this.#timers.push(setInterval(() => this.#closeIdle(), Math.min(10_000, this.#idleMs / 2)));
    // A round at a time: with many sockets, or a slow database, one may last longer than that.
    let round: Promise<void> | undefined;
    this.#timers.push(setInterval(() => void (round ??= this.#checkAll().finally(() => (round = undefined))), this.#checkMs));
    this.#timers.push(setInterval(() => void this.refreshPresence(), this.#presenceMs));
    for (const timer of this.#timers) timer.unref();
  }

  /** Removes this instance's presence members, closes every connection (1001: the backend is stopping) and stops. */
  async stop(): Promise<void> {
    this.#detach?.();
    this.#detach = undefined;
    for (const timer of this.#timers) clearInterval(timer);
    this.#timers = [];
    const tracked = [...this.#connections].flatMap((c) => [...c.tracked.keys()].map((stored) => ({ c, stored })));
    for (const { c, stored } of tracked) c.tracked.delete(stored);
    await Promise.all(tracked.map(({ c, stored }) => this.#announceUntrack(c, stored))).catch(() => undefined);
    for (const connection of this.#connections) connection.close(1001, 'The backend is stopping');
    await this.#unlisten?.().catch(() => undefined);
    this.#unlisten = undefined;
    const goodbye = setTimeout(() => this.#connections.forEach(({ ws }) => ws.terminate()), GOODBYE_MS);
    await new Promise<void>((resolve) => this.#wss.close(() => resolve()));
    clearTimeout(goodbye);
  }

  /** Closes the connections of a session (logout through this instance). */
  closeSession(tokenHash: string): void {
    for (const connection of this.#connections) {
      if (connection.tokenHash === tokenHash) connection.close(CLOSE_UNAUTHORIZED, 'Logged out');
    }
  }

  async #open(ws: WebSocket, request: IncomingMessage): Promise<void> {
    const connection = new Connection(ws);
    this.#connections.add(connection);
    ws.on('close', () => this.#remove(connection));
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, isBinary) => {
      connection.lastSeen = Date.now();
      const tooMany = connection.counts();
      const message = isBinary ? null : parse(data.toString());
      const type = message?.['type'];
      // Not behind a slow database: the client would think that the connection is dead.
      if (type === 'ping' && !tooMany) {
        connection.send(withRef(message!, { type: 'pong' }));
        return;
      }
      if (++connection.waiting >= MAX_WAITING) ws.pause();
      connection.queue = connection.queue
        .then(() => this.#handle(connection, message, tooMany))
        .finally(() => {
          if (--connection.waiting < MAX_WAITING) ws.resume();
        });
    });

    // Logged in when it opens: Authorization header (non-browser clients), or the session cookie, from the app's pages.
    connection.queue = connection.queue.then(async () => {
      const { origin, host } = request.headers;
      const token =
        bearer(request) ?? (cookieCounts(origin, host, this.#config) ? cookie(request, this.#config.auth.cookieName) : null);
      if (token && (await this.#login(connection, token))) return;
      setTimeout(() => {
        if (!connection.user && !connection.visitor) connection.close(CLOSE_UNAUTHORIZED, 'Not logged in');
      }, this.#authMs).unref();
    }).catch((e: unknown) => {
      // The session couldn't be read (the database doesn't answer): the client connects again.
      logError('realtime socket', e);
      connection.close(CLOSE_ERROR, 'Unexpected error');
    });
  }

  /** False: no session for this token. */
  async #login(connection: Connection, token: string): Promise<boolean> {
    const session = await this.#sessions.session(token);
    if (!session) return false;
    if (session.twoFactorMissing) {
      connection.close(CLOSE_TWO_FACTOR, TWO_FACTOR_REASON);
      return true;
    }
    this.#useToken(connection, token, session);
    connection.send({ type: 'ready', user: session.user, connection: connection.id });
    return true;
  }

  #useToken(connection: Connection, token: string, session: FoundSession): void {
    connection.token = token;
    connection.tokenHash = sessionKey(token);
    connection.caller = callerState(session);
  }

  /** Reads the session again: its roles are the ones SQL would read now. False once it ended, and the socket is closed. */
  async #isLoggedIn(connection: Connection): Promise<boolean> {
    const { user, token } = connection;
    if (!user || !token) return false;
    const current = await this.#sessions.session(token);
    if (connection.token !== token) return true; // a new one meanwhile, just checked
    if (!current || current.user.id !== user.id) {
      connection.close(CLOSE_UNAUTHORIZED, 'The session ended');
      return false;
    }
    if (current.twoFactorMissing) {
      connection.close(CLOSE_TWO_FACTOR, TWO_FACTOR_REASON);
      return false;
    }
    this.#useToken(connection, token, current);
    return true;
  }

  async #handle(connection: Connection, message: Message | null, tooMany: boolean): Promise<void> {
    if (!message) {
      connection.send({ type: 'error', code: 'invalid_message', message: 'Messages are JSON objects with a type' });
      return;
    }
    const reply = (body: Message) => connection.send(withRef(message, body));
    const channel = isValidChannel(message['channel']) ? message['channel'] : undefined;
    const error = (code: string, text: string) => reply({ type: 'error', code, message: text, channel });
    if (tooMany) {
      if (!TAKES_TURNS.has(message['type'])) {
        error('rate_limited', 'Too many messages: this one was dropped');
        return;
      }
      await wait(1000 / MAX_MESSAGES_PER_SECOND);
    }
    try {
      await this.#answer(connection, message, reply, error);
    } catch (e) {
      logError('realtime socket', e);
      error('internal_error', 'Unexpected error');
    }
  }

  async #answer(
    connection: Connection,
    message: Message,
    reply: (body: Message) => void,
    error: (code: string, text: string) => void,
  ): Promise<void> {
    const type = message['type'];
    if (type === 'auth') {
      const token = message['token'];
      if (connection.user) {
        if (token === undefined) return; // the cookie did it
        // A new token of the same user (external mode's access tokens expire, docs/auth/external-auth.md): the socket
        // keeps its channels.
        const session = typeof token === 'string' ? await this.#sessions.session(token) : null;
        if (!session || session.user.id !== connection.user.id) {
          error('unauthorized', 'Invalid or expired token, or another user');
          connection.close(CLOSE_UNAUTHORIZED, 'Invalid or expired session');
          return;
        }
        if (session.twoFactorMissing) {
          connection.close(CLOSE_TWO_FACTOR, TWO_FACTOR_REASON);
          return;
        }
        this.#useToken(connection, token as string, session);
        reply({ type: 'authenticated' });
        return;
      }
      if (token === undefined && this.#rules.forVisitors) {
        connection.visitor = true;
        reply({ type: 'ready', user: null, connection: connection.id });
        return;
      }
      if (typeof token !== 'string' || !(await this.#login(connection, token))) {
        error('unauthorized', 'Not logged in');
        connection.close(CLOSE_UNAUTHORIZED, 'Not logged in');
      }
      return;
    }
    const user = connection.user;
    if (!user && !connection.visitor) {
      error('unauthorized', 'Not logged in: send {"type": "auth", "token": …} first');
      return;
    }

    const name = message['channel'];
    if (!isValidChannel(name)) {
      if (TAKES_TURNS.has(type) || type === 'send') error('invalid_channel', 'Invalid channel name');
      else error('invalid_message', `Unknown message type: ${String(type).slice(0, 50)}`);
      return;
    }
    const isPublic = this.#rules.isPublic(name);
    if (!user && !isPublic) {
      error('unauthorized', 'Log in to use this channel');
      return;
    }
    const stored = user ? storedChannel(name, user.id) : name;
    switch (type) {
      case 'join': {
        let place: { position?: string; resync?: true } = {};
        if (!connection.channels.has(stored)) {
          if (connection.channels.size >= MAX_CHANNELS) {
            error('too_many_channels', `At most ${MAX_CHANNELS} channels per connection`);
            return;
          }
          if (user && !(await this.#isLoggedIn(connection))) return;
          if (!isPublic && !(await this.#rules.mayUse(connection.caller, name))) {
            error('channel_forbidden', 'Not allowed to join this channel');
            return;
          }
          if (connection.ws.readyState !== connection.ws.OPEN) return;
          const saved: Subscriber = {
            channel: stored,
            deliver: ({ event, payload, ...at }) =>
              connection.send({ type: 'message', channel: name, event, payload, from: null, position: formatPosition(at) }),
            drained: () => connection.drained(),
            close: () => connection.close(CLOSE_ERROR, 'Come back from the last position'),
          };
          connection.channels.set(stored, { name, saved, allowed: !isPublic });
          let set = this.#byChannel.get(stored);
          if (!set) this.#byChannel.set(stored, (set = new Set()));
          set.add(connection);
          try {
            const last = message['position'];
            const { position, resync } = await this.#saved.subscribe(saved, last === undefined ? undefined : String(last));
            place = { position: formatPosition(position), ...(resync && { resync }) };
          } catch (e) {
            this.#leave(connection, stored);
            throw e;
          }
        }
        // Read after joining: a change made meanwhile is in the members or arrives after (the client applies by key).
        const presence = (await this.#members([stored])).get(stored) ?? [];
        if (!connection.channels.has(stored)) return; // refused meanwhile, by a check
        reply({ type: 'joined', channel: name, presence, ...(isPublic && { public: true }), ...place });
        return;
      }
      case 'leave': {
        this.#leave(connection, stored);
        reply({ type: 'left', channel: name });
        return;
      }
      case 'send': {
        if (!connection.channels.has(stored)) {
          error('not_joined', 'Join the channel before sending to it');
          return;
        }
        if (!user || !(await this.#isAllowed(connection, stored))) {
          error('listen_only', 'You only listen in this channel');
          return;
        }
        const event = message['event'];
        if (!isValidEvent(event)) {
          error('invalid_message', 'Invalid event name');
          return;
        }
        const payload = message['payload'] === undefined ? {} : message['payload'];
        if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
          error('payload_too_large', `Payloads are at most ${MAX_PAYLOAD_BYTES} bytes of JSON`);
          return;
        }
        try {
          if (await this.#rules.onMessage(connection.caller, name, event, payload)) return;
        } catch (e) {
          const { body } = errorJson(e, this.#config.devMode, { method: 'onMessage', url: name });
          error(body.error, body.message);
          return;
        }
        this.#deliver(stored, event, payload, user.id, connection);
        const relay: Relay = { i: this.#instance, c: stored, e: event, p: payload, f: user.id };
        await this.#db.sql.notify(LIVE_CHANNEL, JSON.stringify(relay));
        return;
      }
      case 'track': {
        if (!connection.channels.has(stored)) {
          error('not_joined', 'Join the channel before tracking presence in it');
          return;
        }
        const sent = message['state'] === undefined ? {} : message['state'];
        if (Buffer.byteLength(JSON.stringify(sent), 'utf8') > MAX_PAYLOAD_BYTES) {
          error('payload_too_large', `Presence states are at most ${MAX_PAYLOAD_BYTES} bytes of JSON`);
          return;
        }
        if (!user || !(await this.#isAllowed(connection, stored))) {
          error('listen_only', 'You only listen in this channel');
          return;
        }
        if (!(await this.#isLoggedIn(connection))) return;
        // The project's rule may replace what the app says with checked facts, or refuse it.
        const checked = await this.#rules.presenceState(connection.caller, name, sent);
        if (checked === null) {
          error('presence_forbidden', 'Not allowed to track this presence state in this channel');
          return;
        }
        const state = checked.state;
        if (Buffer.byteLength(JSON.stringify(state), 'utf8') > MAX_PAYLOAD_BYTES) {
          error('payload_too_large', `Presence states are at most ${MAX_PAYLOAD_BYTES} bytes of JSON`);
          return;
        }
        await this.#db.sql`
          INSERT INTO ub.presence (channel, connection_id, user_id, state)
          VALUES (${stored}, ${connection.id}, ${user.id}, CAST(${JSON.stringify(state)} AS text)::jsonb)
          ON CONFLICT (channel, connection_id) DO UPDATE SET state = EXCLUDED.state, seen_at = now()`;
        if (!this.#connections.has(connection) || !connection.channels.get(stored)?.allowed) {
          // Left, closed or refused while writing: remove what was just written.
          await this.#db
            .sql`DELETE FROM ub.presence WHERE channel = ${stored} AND connection_id = ${connection.id}`;
          return;
        }
        connection.tracked.set(stored, state);
        await this.#presence(stored, [{ key: connection.id, user: user.id, state }], []);
        return;
      }
      case 'untrack': {
        this.#untrack(connection, stored);
        return;
      }
      default:
        error('invalid_message', `Unknown message type: ${String(type).slice(0, 50)}`);
    }
  }

  /** May send, and be shown. In a public channel, the rule is asked when someone first does: many only listen. */
  async #isAllowed(connection: Connection, stored: string): Promise<boolean> {
    const channel = connection.channels.get(stored)!;
    if (!channel.allowed && (await this.#isLoggedIn(connection))) {
      channel.allowed = await this.#rules.mayUse(connection.caller, channel.name);
    }
    return channel.allowed;
  }

  /** To this instance's connections in the channel, except the sender. */
  #deliver(stored: string, event: string, payload: unknown, from: string | null, except: Connection | null): void {
    for (const connection of this.#byChannel.get(stored) ?? []) {
      if (connection === except) continue;
      connection.send({ type: 'message', channel: connection.channels.get(stored)?.name, event, payload, from });
    }
  }

  #relayed(text: string): void {
    try {
      const relay = JSON.parse(text) as Relay;
      if (relay.i === this.#instance) return;
      if (relay.t === 'p') this.#deliverPresence(relay.c, relay.j, relay.l);
      else this.#deliver(relay.c, relay.e, relay.p, relay.f, null);
    } catch (e) {
      logError('realtime relay', e);
    }
  }

  /** The members of channels, on every instance. */
  async #members(channels: string[]): Promise<Map<string, Member[]>> {
    const rows = await this.#db.sql<(Member & { channel: string })[]>`
      SELECT channel, connection_id::text AS key, user_id::text AS user, state FROM ub.presence
      WHERE channel = ANY(${channels}) AND seen_at > now() - make_interval(secs => ${(this.#presenceMs * 3) / 1000})
      ORDER BY seen_at`;
    const members = new Map<string, Member[]>();
    for (const { channel, ...member } of rows) {
      if (!members.has(channel)) members.set(channel, []);
      members.get(channel)!.push(member);
    }
    return members;
  }

  /** Sends every connection of this instance `joined` again, with the members its channels have now. */
  async #sendMembers(): Promise<void> {
    try {
      const members = await this.#members([...this.#byChannel.keys()]);
      for (const [stored, connections] of this.#byChannel) {
        for (const connection of connections) {
          const channel = connection.channels.get(stored)?.name;
          connection.send({ type: 'joined', channel, presence: members.get(stored) ?? [] });
        }
      }
    } catch (e) {
      logError('realtime presence', e);
    }
  }

  /** To every connection of this instance in the channel (the one that tracked included), then to the others. */
  async #presence(stored: string, joins: Member[], leaves: Leave[]): Promise<void> {
    this.#deliverPresence(stored, joins, leaves);
    // In several notifications when it doesn't fit in one (many leaves at once, or large states).
    let chunk: Relay & { t: 'p' } = { i: this.#instance, t: 'p', c: stored, j: [], l: [] };
    const relays = [chunk];
    for (const [list, items] of [['j', joins] as const, ['l', leaves] as const]) {
      for (const item of items) {
        const size = Buffer.byteLength(JSON.stringify(chunk), 'utf8') + Buffer.byteLength(JSON.stringify(item), 'utf8');
        if (size > MAX_RELAY_BYTES && chunk.j.length + chunk.l.length > 0) {
          chunk = { i: this.#instance, t: 'p', c: stored, j: [], l: [] };
          relays.push(chunk);
        }
        (chunk[list] as unknown[]).push(item);
      }
    }
    for (const relay of relays) await this.#db.sql.notify(LIVE_CHANNEL, JSON.stringify(relay));
  }

  #deliverPresence(stored: string, joins: Member[], leaves: Leave[]): void {
    for (const connection of this.#byChannel.get(stored) ?? []) {
      connection.send({ type: 'presence', channel: connection.channels.get(stored)?.name, joins, leaves });
    }
  }

  /** Removes the connection's presence in a channel, if it tracked there; announced once removed. */
  #untrack(connection: Connection, stored: string): void {
    if (!connection.tracked.delete(stored)) return;
    this.#announceUntrack(connection, stored).catch((e: unknown) => logError('realtime presence', e));
  }

  async #announceUntrack(connection: Connection, stored: string): Promise<void> {
    try {
      await this.#db
        .sql`DELETE FROM ub.presence WHERE channel = ${stored} AND connection_id = ${connection.id}`;
    } finally {
      // Even when the database is unreachable: the row then expires (and is announced again, which is harmless).
      await this.#presence(stored, [], [{ key: connection.id, user: connection.user!.id }]);
    }
  }

  /**
   * Refreshes the last seen of this instance's members (adding back, and announcing, any removed meanwhile), then
   * removes the members of every instance not seen for 3 refresh periods, and announces them. Runs on a timer.
   */
  async refreshPresence(): Promise<void> {
    try {
      const mine = [...this.#connections].flatMap((c) =>
        [...c.tracked].map(([stored, state]) => ({ stored, key: c.id, user: c.user!.id, state })),
      );
      if (mine.length > 0) {
        const added = await this.#db.sql<(Member & { channel: string })[]>`
          INSERT INTO ub.presence (channel, connection_id, user_id, state)
          SELECT t.channel, t.connection_id, t.user_id, t.state::jsonb
          FROM unnest(${mine.map((m) => m.stored)}::text[], ${mine.map((m) => m.key)}::uuid[],
                      ${mine.map((m) => m.user)}::uuid[], ${mine.map((m) => JSON.stringify(m.state))}::text[])
               AS t(channel, connection_id, user_id, state)
          WHERE EXISTS (SELECT 1 FROM ub.users u WHERE u.id = t.user_id)
          ON CONFLICT (channel, connection_id) DO UPDATE SET seen_at = now()
          RETURNING channel, connection_id::text AS key, user_id::text AS user, state, (xmax = 0) AS inserted`;
        for (const row of added.filter((r) => (r as unknown as { inserted: boolean }).inserted)) {
          await this.#presence(row.channel, [{ key: row.key, user: row.user, state: row.state }], []);
        }
      }
      const expired = await this.#db.sql<(Leave & { channel: string })[]>`
        DELETE FROM ub.presence
        WHERE seen_at < now() - make_interval(secs => ${(this.#presenceMs * 3) / 1000})
        RETURNING channel, connection_id::text AS key, user_id::text AS user`;
      const byChannel = new Map<string, Leave[]>();
      for (const row of expired) {
        if (!byChannel.has(row.channel)) byChannel.set(row.channel, []);
        byChannel.get(row.channel)!.push({ key: row.key, user: row.user });
      }
      for (const [stored, leaves] of byChannel) await this.#presence(stored, [], leaves);
    } catch (e) {
      logError('realtime presence refresh', e);
    }
  }

  #leave(connection: Connection, stored: string): void {
    this.#untrack(connection, stored);
    const joined = connection.channels.get(stored);
    if (joined) this.#saved.unsubscribe(joined.saved);
    connection.channels.delete(stored);
    const set = this.#byChannel.get(stored);
    set?.delete(connection);
    if (set?.size === 0) this.#byChannel.delete(stored);
  }

  #remove(connection: Connection): void {
    this.#connections.delete(connection);
    for (const stored of [...connection.channels.keys()]) this.#leave(connection, stored);
  }

  #closeIdle(): void {
    const limit = Date.now() - this.#idleMs;
    for (const connection of this.#connections) {
      if (connection.lastSeen < limit) connection.close(CLOSE_IDLE, 'Nothing received for too long');
    }
  }

  /** Checks every connection's session now (a session of the login server ended: back-channel logout). */
  recheckAll(): Promise<void> {
    return this.#checkAll();
  }

  /** Asks the rule of a channel again now, for one user's connections or for everyone's (`ub.recheck_channel()`). */
  async recheckChannel(stored: string, userId: string | null): Promise<void> {
    for (const connection of [...(this.#byChannel.get(stored) ?? [])]) {
      if (!userId || connection.user?.id === userId) await this.#check(connection, [stored]);
    }
  }

  async #checkAll(): Promise<void> {
    for (const connection of [...this.#connections]) await this.#check(connection, [...connection.channels.keys()]);
  }

  /** Still logged in, and still allowed on these channels? */
  async #check(connection: Connection, channels: string[]): Promise<void> {
    try {
      if (!(await this.#isLoggedIn(connection))) return;
      for (const stored of channels) {
        const joined = connection.channels.get(stored);
        if (!joined?.allowed || (await this.#rules.mayUse(connection.caller, joined.name))) continue;
        const channel = joined.name;
        if (this.#rules.isPublic(channel)) {
          joined.allowed = false;
          this.#untrack(connection, stored);
          connection.send({ type: 'error', code: 'listen_only', message: 'From now on, you only listen in this channel', channel });
        } else {
          this.#leave(connection, stored);
          connection.send({ type: 'error', code: 'channel_forbidden', message: 'No longer allowed in this channel', channel });
        }
      }
    } catch (e) {
      logError('realtime socket check', e);
    }
  }
}

type Message = Record<string, unknown>;

/** A message as the client sent it; null when it isn't one. */
function parse(text: string): Message | null {
  try {
    const message: unknown = JSON.parse(text);
    return typeof message === 'object' && message !== null && typeof (message as Message)['type'] === 'string' ? (message as Message) : null;
  } catch {
    return null;
  }
}

/** The answer to a message carries its `ref` back. */
function withRef({ ref }: Message, body: Message): Message {
  return typeof ref === 'string' && ref.length <= 50 ? { ...body, ref } : body;
}

function bearer(request: IncomingMessage): string | null {
  const header = request.headers.authorization;
  return header && header.slice(0, 7).toLowerCase() === 'bearer ' ? header.slice(7).trim() : null;
}

function cookie(request: IncomingMessage, name: string): string | null {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
