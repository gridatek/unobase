import { UnobaseError } from './errors.js';

/** Calls the app's handlers, each on its own: one that throws stops neither the others nor the client. */
export function callHandlers<A extends unknown[]>(handlers: Iterable<(...args: A) => void>, ...args: A): void {
  for (const handler of [...handlers]) {
    try {
      handler(...args);
    } catch (e) {
      console.error('Unobase client: a handler failed', e);
    }
  }
}

/** What a channel gets, from your backend or from another app. */
export interface ChannelMessage<P = unknown> {
  event: string;
  payload: P;
  /** The user whose app sent it. Null: your backend (`ub.publish()`, `ub.broadcast()`), which no app can pretend to be. */
  from: string | null;
}

export type ChannelHandler<P = unknown> = (payload: P, message: ChannelMessage<P>) => void;

/** What `ub.publish_changes()` sends when a row of a table changes (docs/features/realtime.md, "Following a table"). */
export interface TableChange<Row = unknown> {
  change: 'insert' | 'update' | 'delete';
  /** The columns the project chose to send. */
  row: Row;
  /** Too big for a message: `row` has only its primary key, or nothing. Load it again. */
  partial?: true;
}

/** Who is in a channel (docs/features/realtime.md, "Who is there"): an app that showed itself with {@link Channel.track}. */
export interface ChannelMember<S = unknown> {
  /** Its connection's id: a user with two devices is two members. */
  key: string;
  /** The user's id. */
  user: string;
  /** This app itself. */
  me: boolean;
  state: S;
}

/** Who came or has a new state (`joins`), and who left, with their last state. */
export interface MembersChange<S = unknown> {
  joins: ChannelMember<S>[];
  leaves: ChannelMember<S>[];
}

export type MembersHandler<S = unknown> = (members: ChannelMember<S>[], change: MembersChange<S>) => void;

/** The minimal WebSocket the client needs: the browser's, Node's global one, or any compatible implementation. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type WebSocketFactory = new (url: string) => WebSocketLike;

/** What the channels need from the client. */
interface SocketTransport {
  /** Opens `/api/realtime/socket`. */
  createSocket(): WebSocketLike;
  /** The token to log in with, or null (cookie mode: the cookie does it). */
  token(): Promise<string | null>;
}

/** A channel the backend failed to open is asked again after this. */
const JOIN_RETRY_MS = 5_000;

const ERROR_STATUS: Record<string, number> = {
  unauthorized: 401,
  channel_forbidden: 403,
  listen_only: 403,
  forbidden: 403,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
};

/** What a channel's handlers are called for. */
interface ChannelHandlers {
  message: Set<{ event: string; handler: ChannelHandler<any> }>;
  joined: Set<() => void>;
  resync: Set<() => void>;
  members: Set<MembersHandler<any>>;
  error: Set<(error: UnobaseError) => void>;
}

/** Adds a handler; returns what removes it. */
function add<H>(handlers: Set<H>, handler: H): () => void {
  handlers.add(handler);
  return () => void handlers.delete(handler);
}

/**
 * A channel (docs/features/realtime.md), from {@link UnobaseClient.channel}. It is joined as soon as the backend answers, and
 * again after a lost connection: what your backend saved for the channel meanwhile (`ub.publish()`) then arrives.
 *
 * Each part of an app that needs a channel asks for its own: they share it, and leave it one by one.
 */
export class Channel {
  readonly name: string;
  readonly #shared: Shared;
  readonly #connection: Connection;
  readonly #handlers: ChannelHandlers;
  #left = false;

  constructor(shared: Shared, connection: Connection, handlers: ChannelHandlers) {
    this.name = shared.name;
    this.#shared = shared;
    this.#connection = connection;
    this.#handlers = handlers;
  }

  /** In the channel now: false until the backend answers, and while the connection is lost. */
  get joined(): boolean {
    return !this.#left && this.#shared.state === 'joined';
  }

  /** Calls `handler` with what is sent to the channel as `event` (`'*'`: everything). Returns a function that removes it. */
  on<P = unknown>(event: string, handler: ChannelHandler<P>): () => void {
    return add(this.#handlers.message, { event, handler });
  }

  /**
   * Sends to everyone else in the channel (also the user's other devices), or to your backend's `onMessage` if it has one. It
   * isn't saved. Returns false when it couldn't be sent: not joined yet, or the connection is lost.
   */
  send(event: string, payload: unknown = {}): boolean {
    return this.joined && this.#connection.send({ type: 'send', channel: this.name, event, payload });
  }

  /**
   * Shows this app to the others in the channel, with `state` (a name, a color…). Kept until {@link untrack} or {@link leave},
   * also after a lost connection. A login or a logout forgets it: call it in {@link onJoined}, to be shown again.
   */
  track(state: unknown = {}): void {
    if (this.#left) return;
    this.#shared.states.delete(this);
    this.#shared.states.set(this, state);
    this.#connection.show(this.#shared);
  }

  /** Doesn't show this app anymore. */
  untrack(): void {
    if (this.#shared.states.delete(this)) this.#connection.show(this.#shared);
  }

  /** Who is in the channel now: the apps that showed themselves ({@link track}). Empty while not joined. */
  get members(): ChannelMember[] {
    return this.joined ? [...this.#shared.members.values()] : [];
  }

  /** Calls `handler` with the members, after each change. */
  onMembers<S = unknown>(handler: MembersHandler<S>): () => void {
    return add(this.#handlers.members, handler);
  }

  /** Calls `handler` once in the channel (now, if it is already), and again each time after a lost connection. */
  onJoined(handler: () => void): () => void {
    if (this.joined) queueMicrotask(() => this.joined && this.#handlers.joined.has(handler) && callHandlers([handler]));
    return add(this.#handlers.joined, handler);
  }

  /** Calls `handler` when something saved may have been missed (away too long): load your data again. */
  onResync(handler: () => void): () => void {
    return add(this.#handlers.resync, handler);
  }

  /**
   * The channel's errors. It isn't joined, and won't be by itself: `channel_forbidden` (403), `unauthorized` (401, until the
   * next login). Something wasn't sent: `payload_too_large` (413), `rate_limited` (429), and those of your `onMessage`.
   */
  onError(handler: (error: UnobaseError) => void): () => void {
    return add(this.#handlers.error, handler);
  }

  /** Leaves the channel. The connection closes with the last one. */
  leave(): void {
    if (this.#left) return;
    this.untrack();
    this.#left = true;
    this.#connection.leave(this, this.#shared);
  }
}

/** A channel as the connection has it: joined once, whatever the number of {@link Channel}s the app asked for. */
class Shared {
  readonly name: string;
  readonly channels = new Map<Channel, ChannelHandlers>();
  /** `away`: not asked on this connection. `refused`: not asked again until `channel()` is called again, or a login. */
  state: 'away' | 'joining' | 'joined' | 'refused' = 'away';
  /** Its last join's `ref`: the answer to one before (left, then joined again) isn't its answer. */
  ref = '';
  /** Visitors may listen to it too: it is worth a connection after a logout. */
  isPublic = false;
  /** Of the last saved message received: what came after it arrives when it is joined again. */
  position: string | undefined;
  readonly members = new Map<string, ChannelMember>();
  /** What each channel gave to `track()`: the last one is shown. */
  readonly states = new Map<Channel, unknown>();
  /** Sent since it was joined. */
  shown = false;

  constructor(name: string) {
    this.name = name;
  }

  receive(message: ChannelMessage): void {
    for (const handlers of [...this.channels.values()]) {
      const listening = [...handlers.message].filter(({ event }) => event === '*' || event === message.event);
      callHandlers(listening.map(({ handler }) => handler), message.payload, message);
    }
  }

  tell(what: 'joined' | 'resync'): void {
    for (const handlers of [...this.channels.values()]) callHandlers(handlers[what]);
  }

  fail(error: UnobaseError): void {
    for (const handlers of [...this.channels.values()]) callHandlers(handlers.error, error);
  }

  /** Applies who left (by key), then who came or has a new state. */
  change(joins: ChannelMember[], leaves: string[]): void {
    const left = leaves.flatMap((key) => this.members.get(key) ?? []);
    for (const { key } of left) this.members.delete(key);
    for (const member of joins) this.members.set(member.key, member);
    for (const [channel, handlers] of [...this.channels]) callHandlers(handlers.members, channel.members, { joins, leaves: left });
  }

  /** Not in it anymore: nobody to see. */
  out(state: 'away' | 'refused'): void {
    this.state = state;
    if (this.members.size > 0) this.change([], [...this.members.keys()]);
  }
}

/** The connection of a client's channels ({@link UnobaseClient.realtime}). */
export interface Realtime {
  /** True while the connection is open, and the backend knows who it is for. */
  readonly connected: boolean;
  /** Leaves every channel, and closes the connection: a program in Node can end. */
  close(): void;
}

/**
 * The one connection of a client, a WebSocket, for all its channels: opened with the first one, closed with the last. It
 * follows the login, and comes back by itself after a drop.
 */
export class Connection implements Realtime {
  readonly #transport: SocketTransport;
  readonly #channels = new Map<string, Shared>();
  #ws: WebSocketLike | null = null;
  #ready = false;
  /** This connection's id: its key among the members. */
  #connection = '';
  /** Whose the last connection was, since the login: a user's id, or null for a visitor. */
  #user: string | null | undefined;
  /** Who the app read is logged in, while this connection was opening ({@link userRead}). */
  #read: string | null | undefined;
  #refs = 0;
  #retryMs = 1000;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #pingTimer: ReturnType<typeof setInterval> | undefined;
  #silenceTimer: ReturnType<typeof setTimeout> | undefined;
  /** The backend refused the session: no new try before it changes. */
  #refused = false;

  constructor(transport: SocketTransport) {
    this.#transport = transport;
  }

  get connected(): boolean {
    return this.#ready;
  }

  close(): void {
    for (const shared of this.#channels.values()) for (const channel of [...shared.channels.keys()]) channel.leave();
    this.#channels.clear();
    this.#disconnect();
  }

  channel(name: string): Channel {
    let shared = this.#channels.get(name);
    if (!shared) this.#channels.set(name, (shared = new Shared(name)));
    const handlers: ChannelHandlers = { message: new Set(), joined: new Set(), resync: new Set(), members: new Set(), error: new Set() };
    const channel = new Channel(shared, this, handlers);
    shared.channels.set(channel, handlers);
    if (shared.state === 'refused') shared.state = 'away';
    if (this.#ready) {
      if (shared.state === 'away') this.#join(shared);
    } else if (!this.#ws && !this.#retryTimer) {
      this.#refused = false;
      this.#connect();
    }
    return channel;
  }

  leave(channel: Channel, shared: Shared): void {
    shared.channels.delete(channel);
    // Once the app has done its work: a part of it that leaves, and another that joins, keep the channel and the connection.
    queueMicrotask(() => {
      if (shared.channels.size > 0 || this.#channels.get(shared.name) !== shared) return;
      this.#channels.delete(shared.name);
      if (this.#channels.size === 0) this.#disconnect();
      else if (shared.state !== 'away') this.send({ type: 'leave', channel: shared.name });
    });
  }

  send(message: object): boolean {
    if (!this.#ready) return false;
    this.#ws!.send(JSON.stringify(message));
    return true;
  }

  /** Shows the others the last state given to `track()`, or nothing anymore. */
  show(shared: Shared): void {
    const { name, state, states } = shared;
    if (state !== 'joined') return;
    shared.shown = true;
    this.send(states.size > 0 ? { type: 'track', channel: name, state: [...states.values()].at(-1) } : { type: 'untrack', channel: name });
  }

  /** The same user's new access token, or the page's first one (external mode): an open connection stays, with its channels. */
  tokenChanged(token: string): void {
    if (this.#refused) this.reopen();
    else this.send({ type: 'auth', token });
  }

  /** The session passed its second step (two-factor): opens what was refused until then. */
  reopen(): void {
    if (!this.#refused) return;
    this.#refused = false;
    if (this.#channels.size > 0) this.#connect();
  }

  /**
   * Who is logged in, null for nobody, as the app has just read (cookie mode). The connection may have been opened with
   * the cookie of before: then again, with today's.
   */
  userRead(user: string | null): void {
    if (this.#ws && !this.#ready) this.#read = user; // not known yet whose it is
    else if (this.#ready ? user !== this.#user : this.#refused && user !== null) this.sessionChanged(user !== null);
  }

  /** After a login or a logout. */
  sessionChanged(loggedIn: boolean): void {
    this.#disconnect();
    this.#forgetUser();
    this.#refused = true;
    if (loggedIn || [...this.#channels.values()].some(({ isPublic }) => isPublic)) this.reopen();
  }

  /** Maybe another user, whom the backend lets in: from now, not from where the other one was, nor shown with their state. */
  #forgetUser(): void {
    this.#user = undefined;
    for (const shared of this.#channels.values()) {
      shared.state = 'away';
      shared.position = undefined;
      shared.states.clear();
    }
  }

  #join(shared: Shared): void {
    shared.state = 'joining';
    shared.ref = String(++this.#refs);
    this.send({ type: 'join', channel: shared.name, position: shared.position, ref: shared.ref });
  }

  #connect(): void {
    const ws = this.#transport.createSocket();
    this.#ws = ws;
    ws.onopen = async () => {
      if (this.#ws !== ws) return;
      this.#startPings(ws);
      const token = await this.#transport.token();
      if (this.#ws === ws) ws.send(JSON.stringify({ type: 'auth', ...(token && { token }) }));
    };
    ws.onmessage = (event) => {
      if (this.#ws !== ws) return;
      clearTimeout(this.#silenceTimer);
      this.#silenceTimer = undefined;
      let message: Record<string, any>;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this.#receive(message);
    };
    ws.onclose = (event) => {
      if (this.#ws !== ws) return;
      const read = this.#read;
      this.#dropped();
      if (event.code !== 4401 && event.code !== 4403) {
        this.#reconnect();
        return;
      }
      if (read) return this.sessionChanged(true);
      this.#refused = true;
      const error =
        event.code === 4401
          ? new UnobaseError(401, 'unauthorized', event.reason || 'Not logged in')
          : new UnobaseError(403, 'two_factor_required', event.reason);
      for (const shared of [...this.#channels.values()]) shared.fail(error);
    };
    ws.onerror = () => undefined; // followed by onclose
  }

  #receive(message: Record<string, any>): void {
    if (message['type'] === 'ready') {
      const user: string | null = message['user']?.id ?? null;
      if (this.#read !== undefined && this.#read !== user) return this.sessionChanged(true);
      this.#ready = true;
      this.#connection = message['connection'];
      this.#retryMs = 1000;
      if (this.#user !== undefined && this.#user !== user) this.#forgetUser(); // a login in another tab
      this.#user = user;
      for (const shared of this.#channels.values()) if (shared.state === 'away') this.#join(shared);
      return;
    }
    if (message['type'] === 'error') {
      this.#failed(message);
      return;
    }
    const shared = this.#channels.get(message['channel']);
    if (!shared) return;
    const members = (list: Omit<ChannelMember, 'me'>[]) => list.map((m) => ({ ...m, me: m.key === this.#connection }));
    switch (message['type']) {
      case 'message': {
        const { event, payload, from, position } = message;
        if (position) shared.position = position;
        shared.receive({ event, payload, from });
        break;
      }
      case 'joined': {
        const answer = shared.state === 'joining' && message['ref'] === shared.ref;
        // Without having asked: the backend had missed changes, and sends the members anew.
        if (!answer && shared.state !== 'joined') return;
        shared.state = 'joined';
        const joins = members(message['presence']);
        const here = new Set(joins.map(({ key }) => key));
        shared.change(joins, [...shared.members.keys()].filter((key) => !here.has(key)));
        if (!answer) return;
        shared.position = message['position'];
        shared.isPublic = message['public'] === true;
        shared.shown = false;
        if (message['resync']) shared.tell('resync');
        shared.tell('joined');
        // As before the connection was lost, unless the app just did it.
        if (shared.states.size > 0 && !shared.shown) this.show(shared);
        break;
      }
      case 'presence':
        // Before `joined`, which brings the members: nothing.
        if (shared.state === 'joined') shared.change(members(message['joins']), message['leaves'].map((m: { key: string }) => m.key));
        break;
    }
  }

  #failed({ code, message, ref, channel: name }: Record<string, any>): void {
    if (code === 'unauthorized' && ref === undefined) return; // the connection closes, and says so
    const error = new UnobaseError(ERROR_STATUS[code] ?? 400, code, message);
    if (ref === undefined) {
      const shared = this.#channels.get(name);
      if (code === 'channel_forbidden') shared?.out('refused'); // not anymore
      shared?.fail(error);
      return;
    }
    // The answer to a join: of a channel since left, there is nobody to tell.
    const shared = [...this.#channels.values()].find((c) => c.state === 'joining' && c.ref === ref);
    if (!shared) return;
    shared.state = code === 'internal_error' ? 'away' : 'refused';
    if (shared.state === 'away') {
      setTimeout(() => {
        if (this.#ready && shared.state === 'away' && shared.channels.size > 0) this.#join(shared);
      }, JOIN_RETRY_MS);
    }
    shared.fail(error);
  }

  /** A ping every 25 seconds; nothing received within 10 seconds means the connection is dead: reconnect. */
  #startPings(ws: WebSocketLike): void {
    this.#pingTimer = setInterval(() => {
      ws.send(JSON.stringify({ type: 'ping' }));
      this.#silenceTimer ??= setTimeout(() => {
        ws.close(4000, 'No answer');
        this.#dropped();
        this.#reconnect();
      }, 10_000);
    }, 25_000);
  }

  #dropped(): void {
    this.#ws = null;
    this.#ready = false;
    this.#read = undefined;
    clearInterval(this.#pingTimer);
    clearTimeout(this.#silenceTimer);
    this.#silenceTimer = undefined;
    for (const shared of this.#channels.values()) if (shared.state !== 'refused') shared.out('away');
  }

  #reconnect(): void {
    if (this.#channels.size === 0) return;
    const delay = this.#retryMs;
    this.#retryMs = Math.min(this.#retryMs * 2, 30_000);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      this.#connect();
    }, delay);
  }

  #disconnect(): void {
    const ws = this.#ws;
    this.#dropped();
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    this.#retryMs = 1000;
    ws?.close(1000, 'Closed by the client');
  }
}
