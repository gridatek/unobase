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
import { Presence, type PresenceRelay } from './presence.ts';
import type { ChannelRules, RealtimeChannel } from './rules.ts';
import type { SavedMessages, Subscriber } from './saved.ts';

/** The notification that relays what isn't saved to the other backend instances (it carries the message). */
const LIVE_CHANNEL = 'unobase_realtime_live';
const RECHECK_CHANNEL = 'unobase_realtime_recheck';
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

/** Time to log in with an `auth` message. */
const AUTH_MS = 10_000;
/** A connection that sent nothing for this long is closed (clients ping every 25 seconds). */
const IDLE_MS = 60_000;
/** How often sessions and channels are checked again. */
const CHECK_MS = 30_000;

/**
 * Relayed through NOTIFY to the other instances (short keys: the payload limit is 8000 bytes): a message, or a
 * presence change (`t: 'p'`). `i` is the sending instance, which already delivered it to its own connections; none for
 * `ub.broadcast()`, which has no sender either (`f` is null).
 */
type Relay = { i?: string } & (MessageRelay | PresenceRelay);

interface MessageRelay {
  t?: undefined;
  c: string;
  e: string;
  p: unknown;
  f: string | null;
}

/** A channel a connection is in. */
interface JoinedChannel {
  /** The name the client used. */
  readonly name: string;
  /** The project's, with its rules. */
  readonly definition: RealtimeChannel;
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
  /** The `auth` messages that came and aren't answered yet: the database may be slow. */
  logins = 0;
  /** By their stored names. */
  readonly channels = new Map<string, JoinedChannel>();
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

  /** Nobody is logged in, or not anymore. Unless a token waits to be checked: the client then connects again, with it. */
  closeLoggedOut(reason: string): void {
    if (this.logins > 0) this.close(CLOSE_ERROR, 'The login took too long');
    else this.close(CLOSE_UNAUTHORIZED, reason);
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
 * the other instances through NOTIFY. What `ub.publish()` saved comes from {@link SavedMessages}, who is there from
 * {@link Presence}.
 */
export class Connections {
  readonly #db: Db;
  readonly #sessions: Sessions;
  readonly #config: UnobaseConfig;
  readonly #rules: ChannelRules;
  readonly #saved: SavedMessages;
  readonly #presence: Presence;
  readonly #instance = randomUUID();
  readonly #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  readonly #connections = new Set<Connection>();
  readonly #byChannel = new Map<string, Set<Connection>>();
  #timers: NodeJS.Timeout[] = [];
  readonly #unlisten: (() => Promise<void>)[] = [];
  #detach?: () => void;

  constructor(
    db: Db,
    sessions: Sessions,
    config: UnobaseConfig,
    rules: ChannelRules,
    saved: SavedMessages,
  ) {
    this.#db = db;
    this.#sessions = sessions;
    this.#config = config;
    this.#rules = rules;
    this.#saved = saved;
    this.#presence = new Presence(db, {
      changed: (channel, joins, leaves) => this.#tell(channel, { type: 'presence', joins, leaves }),
      relay: (change) => this.#relay(change),
    });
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
    await this.#saved.start();
    const recheck = await this.#db.sql.listen(RECHECK_CHANNEL, (text) => {
      const { channel, user } = JSON.parse(text) as { channel: string; user: string | null };
      void this.recheckChannel(channel, user);
    });
    this.#unlisten.push(() => recheck.unlisten());
    const listener = await this.#db.sql.listen(
      LIVE_CHANNEL,
      (payload) => this.#relayed(payload),
      // Also called after the dedicated connection reconnects: the other instances' changes were missed meanwhile.
      () => void this.#sendMembers(),
    );
    this.#unlisten.push(() => listener.unlisten());
    this.#timers.push(setInterval(() => this.#closeIdle(), 10_000));
    // A round at a time: with many sockets, or a slow database, one may last longer than that.
    let round: Promise<void> | undefined;
    this.#timers.push(setInterval(() => void (round ??= this.recheckAll().finally(() => (round = undefined))), CHECK_MS));
    for (const timer of this.#timers) timer.unref();
    this.#presence.start();
  }

  /** Removes this instance's presence members, closes every connection (1001: the backend is stopping) and stops. */
  async stop(): Promise<void> {
    this.#detach?.();
    this.#detach = undefined;
    for (const timer of this.#timers) clearInterval(timer);
    this.#timers = [];
    await this.#presence.stop();
    for (const connection of this.#connections) connection.close(1001, 'The backend is stopping');
    for (const unlisten of this.#unlisten.splice(0)) await unlisten().catch(() => undefined);
    await this.#saved.stop();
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
      if (type === 'auth') connection.logins++;
      connection.queue = connection.queue
        .then(() => this.#handle(connection, message, tooMany))
        .finally(() => {
          if (type === 'auth') connection.logins--;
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
        if (!connection.user && !connection.visitor) connection.closeLoggedOut('Not logged in');
      }, AUTH_MS).unref();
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
      connection.closeLoggedOut('The session ended');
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
      // A token that couldn't be checked (the database doesn't answer) isn't a bad one: the client connects again.
      if (message['type'] === 'auth') connection.close(CLOSE_ERROR, 'Unexpected error');
    }
  }

  async #answer(connection: Connection, message: Message, reply: Reply, error: Refuse): Promise<void> {
    const { type, channel: name } = message;
    if (type === 'auth') return this.#authenticate(connection, message['token'], reply, error);
    const { user } = connection;
    if (!user && !connection.visitor) return error('unauthorized', 'Not logged in: send {"type": "auth", "token": …} first');
    if (!TAKES_TURNS.has(type) && type !== 'send') return error('invalid_message', `Unknown message type: ${String(type).slice(0, 50)}`);
    if (!isValidChannel(name)) return error('invalid_channel', 'Invalid channel name');

    const stored = user ? storedChannel(name, user.id) : name;
    if (type === 'join') return this.#join(connection, name, stored, message['position'], reply, error);
    if (type === 'leave') {
      this.#leave(connection, stored);
      return reply({ type: 'left', channel: name });
    }
    if (type === 'untrack') return this.#presence.hide(stored, connection.id);

    const joined = connection.channels.get(stored);
    if (!joined) return error('not_joined', 'Join the channel first');
    if (!user || !(await this.#isAllowed(connection, joined))) return error('listen_only', 'You only listen in this channel');
    if (type === 'send') return this.#send(connection, user, joined, stored, message, error);
    if (type === 'track') return this.#track(connection, user, joined, stored, message, error);
  }

  async #authenticate(connection: Connection, token: unknown, reply: Reply, error: Refuse): Promise<void> {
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
      if (session.twoFactorMissing) return connection.close(CLOSE_TWO_FACTOR, TWO_FACTOR_REASON);
      this.#useToken(connection, token as string, session);
      return reply({ type: 'authenticated' });
    }
    if (token === undefined && this.#rules.forVisitors) {
      connection.visitor = true;
      return reply({ type: 'ready', user: null, connection: connection.id });
    }
    if (typeof token !== 'string' || !(await this.#login(connection, token))) {
      error('unauthorized', 'Not logged in');
      connection.close(CLOSE_UNAUTHORIZED, 'Not logged in');
    }
  }

  async #join(connection: Connection, name: string, stored: string, last: unknown, reply: Reply, error: Refuse): Promise<void> {
    const definition = this.#rules.find(name);
    const isPublic = definition?.public === true;
    if (!connection.user && !isPublic) return error('unauthorized', 'Log in to use this channel');
    const resume: { position?: string; resync?: true } = {};
    let afterResync: (() => void) | undefined;
    if (!connection.channels.has(stored)) {
      if (connection.channels.size >= MAX_CHANNELS) {
        return error('too_many_channels', `At most ${MAX_CHANNELS} channels per connection`);
      }
      if (connection.user && !(await this.#isLoggedIn(connection))) return;
      if (!definition || (!isPublic && !(await this.#rules.mayUse(connection.caller, definition, name)))) {
        return error('channel_forbidden', 'Not allowed to join this channel');
      }
      if (connection.ws.readyState !== connection.ws.OPEN) return;
      const saved: Subscriber = {
        channel: stored,
        deliver: ({ event, payload, ...at }) => {
          // A saved message can arrive while we read presence. The join must acknowledge it too.
          resume.position = formatPosition(at);
          connection.send({ type: 'message', channel: name, event, payload, from: null, position: resume.position });
        },
        drained: () => connection.drained(),
        close: () => connection.close(CLOSE_ERROR, 'Come back from the last position'),
      };
      connection.channels.set(stored, { name, definition, saved, allowed: !isPublic });
      let set = this.#byChannel.get(stored);
      if (!set) this.#byChannel.set(stored, (set = new Set()));
      set.add(connection);
      try {
        const subscription = await this.#saved.subscribe(saved, last === undefined ? undefined : String(last));
        resume.position ??= formatPosition(subscription.position);
        afterResync = subscription.afterResync;
        if (afterResync) resume.resync = true;
      } catch (e) {
        this.#leave(connection, stored);
        throw e;
      }
    }
    // Read after joining: a change made meanwhile is in the members or arrives after (the client applies by key).
    const members = await this.#presence.members([stored]).catch((e: unknown) => {
      // A retry must subscribe again and get a resume position.
      if (resume.position) this.#leave(connection, stored);
      throw e;
    });
    if (!connection.channels.has(stored)) return; // refused meanwhile, by a check
    reply({ type: 'joined', channel: name, presence: members.get(stored), ...(isPublic && { public: true }), ...resume });
    afterResync?.();
  }

  async #send(connection: Connection, user: CurrentUser, joined: JoinedChannel, stored: string, message: Message, error: Refuse): Promise<void> {
    const { event, payload = {} } = message;
    if (!isValidEvent(event)) return error('invalid_message', 'Invalid event name');
    if (isTooLarge(payload)) return error('payload_too_large', `Payloads are at most ${MAX_PAYLOAD_BYTES} bytes of JSON`);
    try {
      if (await this.#rules.onMessage(connection.caller, joined.definition, joined.name, event, payload)) return;
    } catch (e) {
      const { body } = errorJson(e, this.#config.devMode, { method: 'onMessage', url: joined.name });
      return error(body.error, body.message);
    }
    this.#tell(stored, { type: 'message', event, payload, from: user.id }, connection);
    await this.#relay({ c: stored, e: event, p: payload, f: user.id });
  }

  async #track(connection: Connection, user: CurrentUser, joined: JoinedChannel, stored: string, message: Message, error: Refuse): Promise<void> {
    const { state: sent = {} } = message;
    const tooLarge = () => error('payload_too_large', `Presence states are at most ${MAX_PAYLOAD_BYTES} bytes of JSON`);
    if (isTooLarge(sent)) return tooLarge();
    if (!(await this.#isLoggedIn(connection))) return;
    // The project's rule may replace what the app says with checked facts, or refuse it.
    const checked = await this.#rules.presenceState(connection.caller, joined.definition, joined.name, sent);
    if (!checked) return error('presence_forbidden', 'Not allowed to track this presence state in this channel');
    if (isTooLarge(checked.state)) return tooLarge();
    // Left, closed or refused while writing: not shown.
    const stays = () => this.#connections.has(connection) && connection.channels.get(stored)?.allowed === true;
    await this.#presence.show(stored, { key: connection.id, user: user.id, state: checked.state }, stays);
  }

  /** May send, and be shown. In a public channel, the rule is asked when someone first does: many only listen. */
  async #isAllowed(connection: Connection, joined: JoinedChannel): Promise<boolean> {
    if (!joined.allowed && (await this.#isLoggedIn(connection))) {
      joined.allowed = await this.#rules.mayUse(connection.caller, joined.definition, joined.name);
    }
    return joined.allowed;
  }

  /** This instance's connections in the channel, by the name each one used. */
  #tell(stored: string, message: object, except?: Connection): void {
    for (const connection of this.#byChannel.get(stored) ?? []) {
      if (connection !== except) connection.send({ ...message, channel: connection.channels.get(stored)!.name });
    }
  }

  /** To the other instances. */
  async #relay(change: MessageRelay | PresenceRelay): Promise<void> {
    await this.#db.sql.notify(LIVE_CHANNEL, JSON.stringify({ i: this.#instance, ...change } satisfies Relay));
  }

  #relayed(text: string): void {
    try {
      const relay = JSON.parse(text) as Relay;
      if (relay.i === this.#instance) return;
      if (relay.t === 'p') this.#tell(relay.c, { type: 'presence', joins: relay.j, leaves: relay.l });
      else this.#tell(relay.c, { type: 'message', event: relay.e, payload: relay.p, from: relay.f });
    } catch (e) {
      logError('realtime relay', e);
    }
  }

  /** `joined` again, with the members now: changes may have been missed. */
  async #sendMembers(): Promise<void> {
    try {
      const members = await this.#presence.members([...this.#byChannel.keys()]);
      for (const [stored, presence] of members) this.#tell(stored, { type: 'joined', presence });
    } catch (e) {
      logError('realtime presence', e);
    }
  }

  /** Refreshes who is there now, as its timer does. */
  refreshPresence(): Promise<void> {
    return this.#presence.refresh();
  }

  #leave(connection: Connection, stored: string): void {
    this.#presence.hide(stored, connection.id);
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
    const limit = Date.now() - IDLE_MS;
    for (const connection of this.#connections) {
      if (connection.lastSeen < limit) connection.close(CLOSE_IDLE, 'Nothing received for too long');
    }
  }

  /** Checks every connection's session now (a session of the login server ended: back-channel logout), and its channels. */
  async recheckAll(): Promise<void> {
    for (const connection of [...this.#connections]) await this.#check(connection, [...connection.channels.keys()]);
  }

  /** Asks the rule of a channel again now, for one user's connections or for everyone's (`ub.recheck_channel()`). */
  async recheckChannel(stored: string, userId: string | null): Promise<void> {
    for (const connection of [...(this.#byChannel.get(stored) ?? [])]) {
      if (!userId || connection.user?.id === userId) await this.#check(connection, [stored]);
    }
  }

  /** Still logged in, and still allowed on these channels? */
  async #check(connection: Connection, channels: string[]): Promise<void> {
    try {
      if (!(await this.#isLoggedIn(connection))) return;
    } catch (e) {
      logError('realtime socket check', e);
      return;
    }
    for (const stored of channels) {
      const joined = connection.channels.get(stored);
      if (!joined?.allowed) continue;
      try {
        if (!(await this.#rules.mayUse(connection.caller, joined.definition, joined.name))) this.#refuse(connection, joined, stored);
      } catch (e) {
        // A mistake in this channel's rule: it refuses nobody, and the other channels are still checked.
        logError(`realtime check of ${joined.name}`, e);
      }
    }
  }

  /** The rule let them in, and doesn't anymore. */
  #refuse(connection: Connection, joined: JoinedChannel, stored: string): void {
    const channel = joined.name;
    if (joined.definition.public) {
      joined.allowed = false;
      this.#presence.hide(stored, connection.id);
      connection.send({ type: 'error', code: 'listen_only', message: 'From now on, you only listen in this channel', channel });
    } else {
      this.#leave(connection, stored);
      connection.send({ type: 'error', code: 'channel_forbidden', message: 'No longer allowed in this channel', channel });
    }
  }
}

type Message = Record<string, unknown>;
type Reply = (body: Message) => void;
type Refuse = (code: string, text: string) => void;

const isTooLarge = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_PAYLOAD_BYTES;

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
