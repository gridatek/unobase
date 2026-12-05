import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';

import { type WebSocket, WebSocketServer } from 'ws';

import type { AuthService } from '../auth/service.ts';
import { hashToken } from '../auth/tokens.ts';
import type { CurrentUser } from '../context.ts';
import type { Db } from '../db.ts';
import { isValidChannel, isValidEvent, MAX_CHANNELS, MAX_PAYLOAD_BYTES, mayUse, storedChannel } from './channels.ts';

/** The notification that relays broadcasts between backend instances (it carries the message). */
export const LIVE_CHANNEL = 'unobase_realtime_live';
export const SOCKET_PATH = '/realtime/socket';

/** Closing codes (docs/realtime.md, "Live channels"). */
export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_IDLE = 4408;

const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_MESSAGES_PER_SECOND = 30;
/** A connection with this much unsent data is too slow: closed (it reconnects). */
const MAX_BUFFERED_BYTES = 1024 * 1024;

export interface LiveTiming {
  /** Time to log in with an `auth` message. */
  authMs?: number;
  /** A connection that sent nothing for this long is closed (clients ping every 25 seconds). */
  idleMs?: number;
  /** How often sessions and channels are checked again. */
  checkMs?: number;
}

/** A relayed broadcast, as sent through NOTIFY (short keys: the payload limit is 8000 bytes). */
interface Relay {
  /** The sending instance, which already delivered it to its own connections. */
  i: string;
  c: string;
  e: string;
  p: unknown;
  f: string;
}

class Connection {
  readonly id = randomUUID();
  user: CurrentUser | null = null;
  token: string | null = null;
  tokenHash: string | null = null;
  /** Stored channel name → the name the client used. */
  readonly channels = new Map<string, string>();
  lastSeen = Date.now();
  windowStart = 0;
  windowCount = 0;
  /** Messages are handled one after the other, in order (some wait for the database). */
  queue: Promise<void> = Promise.resolve();
  readonly ws: WebSocket;

  constructor(ws: WebSocket) {
    this.ws = ws;
  }

  send(message: object): void {
    if (this.ws.readyState !== this.ws.OPEN) return;
    if (this.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.ws.terminate(); // too slow: it reconnects
      return;
    }
    this.ws.send(JSON.stringify(message));
  }

  close(code: number, reason: string): void {
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) {
      this.ws.close(code, reason);
    }
  }
}

/**
 * Live channels over WebSocket (LiveHub.java), docs/realtime.md: join, leave and broadcast, not stored. Broadcasts are
 * delivered right away to this instance's connections and relayed to the other instances through NOTIFY.
 */
export class LiveHub {
  readonly #db: Db;
  readonly #auth: AuthService;
  readonly #cookieName: string;
  readonly #authMs: number;
  readonly #idleMs: number;
  readonly #checkMs: number;
  readonly #instance = randomUUID();
  readonly #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  readonly #connections = new Set<Connection>();
  readonly #byChannel = new Map<string, Set<Connection>>();
  #timers: NodeJS.Timeout[] = [];
  #unlisten: (() => Promise<void>) | undefined;

  constructor(db: Db, auth: AuthService, cookieName: string, timing: LiveTiming = {}) {
    this.#db = db;
    this.#auth = auth;
    this.#cookieName = cookieName;
    this.#authMs = timing.authMs ?? 10_000;
    this.#idleMs = timing.idleMs ?? 60_000;
    this.#checkMs = timing.checkMs ?? 30_000;
  }

  /** Accepts WebSocket upgrades on `/realtime/socket`; other upgrade requests are refused. */
  attach(server: Server): void {
    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (request.url ?? '').split('?')[0];
      if (path !== SOCKET_PATH) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      this.#wss.handleUpgrade(request, socket, head, (ws) => this.#open(ws, request));
    });
  }

  async start(): Promise<void> {
    const listener = await this.#db.sql.listen(LIVE_CHANNEL, (payload) => this.#relayed(payload));
    this.#unlisten = () => listener.unlisten();
    this.#timers.push(setInterval(() => this.#closeIdle(), Math.min(10_000, this.#idleMs / 2)));
    this.#timers.push(setInterval(() => void this.#checkAll(), this.#checkMs));
    for (const timer of this.#timers) timer.unref();
  }

  /** Closes every connection (1001: the backend is stopping) and stops listening. */
  async stop(): Promise<void> {
    for (const timer of this.#timers) clearInterval(timer);
    this.#timers = [];
    for (const connection of this.#connections) connection.close(1001, 'The backend is stopping');
    await this.#unlisten?.().catch(() => undefined);
    this.#unlisten = undefined;
    await new Promise<void>((resolve) => this.#wss.close(() => resolve()));
  }

  /** Closes the sockets of a session (logout through this instance). */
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
      connection.queue = connection.queue
        .then(() => this.#handle(connection, isBinary ? null : data.toString()))
        .catch((e: unknown) => {
          console.error('Unobase: realtime socket:', e);
          connection.send({ type: 'error', code: 'internal_error', message: 'Unexpected error' });
        });
    });

    // Logged in when it opens: Authorization header (non-browser clients), or the session cookie from the same origin.
    connection.queue = connection.queue.then(async () => {
      const token = bearer(request) ?? (sameOrigin(request) ? cookie(request, this.#cookieName) : null);
      if (token && (await this.#login(connection, token))) return;
      setTimeout(() => {
        if (!connection.user) connection.close(CLOSE_UNAUTHORIZED, 'Not logged in');
      }, this.#authMs).unref();
    });
  }

  async #login(connection: Connection, token: string): Promise<boolean> {
    const user = await this.#auth.findSession(token);
    if (!user) return false;
    connection.user = user;
    connection.token = token;
    connection.tokenHash = hashToken(token);
    connection.send({ type: 'ready', user });
    return true;
  }

  async #handle(connection: Connection, text: string | null): Promise<void> {
    const now = Date.now();
    if (now - connection.windowStart >= 1000) {
      connection.windowStart = now;
      connection.windowCount = 0;
    }
    if (++connection.windowCount > MAX_MESSAGES_PER_SECOND) {
      connection.send({ type: 'error', code: 'rate_limited', message: 'Too many messages: this one was dropped' });
      return;
    }

    let message: Record<string, unknown>;
    try {
      message = text === null ? null : JSON.parse(text);
    } catch {
      message = null as never;
    }
    if (
      typeof message !== 'object' ||
      message === null ||
      Array.isArray(message) ||
      typeof message['type'] !== 'string'
    ) {
      connection.send({ type: 'error', code: 'invalid_message', message: 'Messages are JSON objects with a type' });
      return;
    }
    const ref = typeof message['ref'] === 'string' && message['ref'].length <= 50 ? message['ref'] : undefined;
    const reply = (body: Record<string, unknown>) => connection.send(ref === undefined ? body : { ...body, ref });
    const error = (code: string, text: string, channel?: string) =>
      reply(
        channel === undefined
          ? { type: 'error', code, message: text }
          : { type: 'error', code, message: text, channel },
      );

    const type = message['type'];
    if (type === 'ping') {
      reply({ type: 'pong' });
      return;
    }
    if (type === 'auth') {
      if (connection.user) {
        error('invalid_message', 'Already logged in');
        return;
      }
      const token = message['token'];
      if (typeof token !== 'string' || !(await this.#login(connection, token))) {
        error('unauthorized', 'Invalid or expired session');
        connection.close(CLOSE_UNAUTHORIZED, 'Invalid or expired session');
      }
      return;
    }
    const user = connection.user;
    if (!user) {
      error('unauthorized', 'Not logged in: send {"type": "auth", "token": …} first');
      return;
    }

    const channel = message['channel'];
    if (type === 'join' || type === 'leave' || type === 'broadcast') {
      if (!isValidChannel(channel)) {
        error('invalid_channel', 'Invalid channel name');
        return;
      }
    }
    switch (type) {
      case 'join': {
        const name = channel as string;
        const stored = storedChannel(name, user.id);
        if (!connection.channels.has(stored)) {
          if (connection.channels.size >= MAX_CHANNELS) {
            error('too_many_channels', `At most ${MAX_CHANNELS} channels per socket`, name);
            return;
          }
          if (!(await mayUse(this.#db, user.id, name))) {
            error('channel_forbidden', 'Not allowed to join this channel', name);
            return;
          }
          if (connection.ws.readyState !== connection.ws.OPEN) return;
          connection.channels.set(stored, name);
          let set = this.#byChannel.get(stored);
          if (!set) this.#byChannel.set(stored, (set = new Set()));
          set.add(connection);
        }
        reply({ type: 'joined', channel: name });
        return;
      }
      case 'leave': {
        this.#leave(connection, storedChannel(channel as string, user.id));
        reply({ type: 'left', channel });
        return;
      }
      case 'broadcast': {
        const name = channel as string;
        const stored = storedChannel(name, user.id);
        if (!connection.channels.has(stored)) {
          error('not_joined', 'Join the channel before broadcasting to it', name);
          return;
        }
        const event = message['event'];
        if (!isValidEvent(event)) {
          error('invalid_message', 'Invalid event name', name);
          return;
        }
        const payload = message['payload'] === undefined ? {} : message['payload'];
        if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
          error('payload_too_large', `Payloads are at most ${MAX_PAYLOAD_BYTES} bytes of JSON`, name);
          return;
        }
        this.#deliver(stored, event, payload, user.id, connection);
        const relay: Relay = { i: this.#instance, c: stored, e: event, p: payload, f: user.id };
        await this.#db.sql.notify(LIVE_CHANNEL, JSON.stringify(relay));
        return;
      }
      default:
        error('invalid_message', `Unknown message type: ${String(type).slice(0, 50)}`);
    }
  }

  /** To this instance's connections in the channel, except the sender. */
  #deliver(stored: string, event: string, payload: unknown, from: string, except: Connection | null): void {
    for (const connection of this.#byChannel.get(stored) ?? []) {
      if (connection === except) continue;
      connection.send({ type: 'broadcast', channel: connection.channels.get(stored), event, payload, from });
    }
  }

  #relayed(text: string): void {
    try {
      const relay = JSON.parse(text) as Relay;
      if (relay.i !== this.#instance) this.#deliver(relay.c, relay.e, relay.p, relay.f, null);
    } catch (e) {
      console.error('Unobase: realtime relay:', e);
    }
  }

  #leave(connection: Connection, stored: string): void {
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

  /** Still logged in, and still allowed on each channel? */
  async #checkAll(): Promise<void> {
    for (const connection of [...this.#connections]) {
      const user = connection.user;
      if (!user || !connection.token) continue;
      try {
        const current = await this.#auth.findSession(connection.token);
        if (!current || current.id !== user.id) {
          connection.close(CLOSE_UNAUTHORIZED, 'The session ended');
          continue;
        }
        for (const [stored, name] of [...connection.channels]) {
          if (!(await mayUse(this.#db, user.id, name))) {
            this.#leave(connection, stored);
            connection.send({
              type: 'error',
              code: 'channel_forbidden',
              message: 'No longer allowed in this channel',
              channel: name,
            });
          }
        }
      } catch (e) {
        console.error('Unobase: realtime socket check:', e);
      }
    }
  }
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

/** A browser sends the cookie from any site that opens a socket: accept it only from the backend's own origin. */
function sameOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return true; // not a browser
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}
