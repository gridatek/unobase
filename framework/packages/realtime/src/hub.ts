import type { Db } from '@unobase/core';
import { comparePositions, type Position } from './position.ts';

/** The notification `ub.publish()` sends at commit to wake the backends (it carries no data). */
const WAKE_CHANNEL = 'unobase_realtime';
const BATCH = 500;
/** A client this many events behind is disconnected; it resumes from its last position. */
export const MAX_BEHIND = 1000;

/** A stored event, as read from `ub.events`. */
export interface RealtimeEvent extends Position {
  /** The stored channel, e.g. `user:<id>` or `project:42`. */
  channel: string;
  event: string;
  payload: unknown;
}

/** One SSE stream: its channels, its position, and where to send events. Created by the route. */
export interface Subscriber {
  /** Stored channel names (`user:<id>`, `project:42`). */
  readonly channels: ReadonlySet<string>;
  /** The SHA-256 of the session token, to close the stream on logout. */
  readonly tokenHash: string;
  /** Called in delivery order, once per event after the subscriber's position. */
  deliver(event: RealtimeEvent): void;
  /** Resolves when the client has read what was delivered, or is gone. */
  drained(): Promise<void>;
  /** Ends the stream (the client reconnects, and gets 401 or 403 if it lost access). */
  close(): void;
  /** Checks now that the session is still valid, closing the stream if not (otherwise done every 30 seconds). */
  recheck?(): void;
}

interface Registration {
  subscriber: Subscriber;
  /** The last event sent (or the start position): later events only. */
  position: Position | null;
  /** While the subscriber replays from the database, live events wait here. */
  buffer: RealtimeEvent[] | null;
}

interface Row {
  tx: string;
  id: string;
  channel: string;
  event: string;
  payload: unknown;
}

/**
 * Delivers stored events to the SSE streams of this backend instance, docs/features/realtime.md:
 *
 * - one dedicated `LISTEN` connection, woken by `ub.publish()` at commit, plus a check every second;
 * - events read in `(tx, id)` order from finished transactions only (`tx` below the snapshot's `xmin`), so none is
 *   skipped, even one committed late by a slow transaction;
 * - each subscriber first replays from its own position (resume), with live events buffered meanwhile, then gets
 *   live events after its position: never twice, never out of order;
 * - deletes events older than the retention, every hour.
 */
export class RealtimeHub {
  readonly #db: Db;
  readonly #retentionHours: number;
  readonly #pollMs: number;
  /** The last event read (or `(xmin, 0)` when there were no subscribers). */
  #position: Position = { tx: 0n, id: 0n };
  readonly #registrations = new Set<Registration>();
  readonly #byChannel = new Map<string, Set<Registration>>();
  #reading: Promise<void> | undefined;
  #readAgain = false;
  #reconnected = false;
  #timers: NodeJS.Timeout[] = [];
  #unlisten: (() => Promise<void>) | undefined;
  #enabled = false;

  constructor(db: Db, options: { retentionHours: number; pollMs?: number }) {
    this.#db = db;
    this.#retentionHours = options.retentionHours;
    this.#pollMs = options.pollMs ?? 1000;
  }

  /** False when the database has no `ub.events` table (no realtime migration): `/api/realtime/events` answers 404. */
  get enabled(): boolean {
    return this.#enabled;
  }

  /** Starts listening. Events published from now on are delivered. */
  async start(): Promise<void> {
    const [found] = await this.#db.sql<{ ok: boolean }[]>`SELECT to_regclass('ub.events') IS NOT NULL AS ok`;
    if (!found?.ok) {
      console.warn('Unobase: realtime is off: no ub.events table (see docs/features/realtime.md)');
      return;
    }
    this.#enabled = true;
    this.#position = { tx: await this.xmin(), id: 0n };
    const listener = await this.#db.sql.listen(
      WAKE_CHANNEL,
      () => this.wake(),
      // Also called after the dedicated connection reconnects: catch up on what was published meanwhile.
      () => {
        this.#reconnected = true;
        void this.wake();
      },
    );
    this.#unlisten = () => listener.unlisten();
    this.#timers.push(setInterval(() => this.wake(), this.#pollMs));
    this.#timers.push(setInterval(() => void this.cleanup().catch(logError), 60 * 60 * 1000));
    for (const timer of this.#timers) {
      timer.unref();
    }
  }

  /** Stops listening and closes every stream. */
  async stop(): Promise<void> {
    for (const timer of this.#timers) {
      clearInterval(timer);
    }
    this.#timers = [];
    for (const registration of [...this.#registrations]) {
      registration.subscriber.close();
    }
    await this.#unlisten?.().catch(() => undefined);
    this.#unlisten = undefined;
    await this.#reading;
  }

  /**
   * Adds a stream. Replays the events after `from` (a client's `Last-Event-ID`), or starts from now when `from` is
   * null, then delivers live events. Returns the position the subscriber is at once caught up (for `ready`).
   */
  async subscribe(subscriber: Subscriber, from: Position | null): Promise<Position> {
    const registration: Registration = {
      subscriber,
      position: null,
      buffer: [],
    };
    this.#registrations.add(registration);
    for (const channel of subscriber.channels) {
      let set = this.#byChannel.get(channel);
      if (!set) {
        this.#byChannel.set(channel, (set = new Set()));
      }
      set.add(registration);
    }

    try {
      let position: Position;
      if (from === null) {
        // Everything not finished now is still to come, and will be read by the hub.
        position = { tx: await this.xmin(), id: 0n };
      } else {
        position = from;
        for (;;) {
          const rows = await this.#read(position, [...subscriber.channels]);
          for (const event of rows) {
            subscriber.deliver(event);
            position = event;
          }
          // At the client's pace: a long replay isn't falling behind.
          await subscriber.drained();
          if (!this.#registrations.has(registration)) return position; // closed meanwhile
          if (rows.length < BATCH) {
            break;
          }
        }
      }
      // Live events that arrived during the replay: those after its end, in order.
      const buffered = registration.buffer ?? [];
      registration.buffer = null;
      registration.position = position;
      for (const event of buffered) {
        this.#send(registration, event);
      }
      return registration.position;
    } catch (e) {
      this.unsubscribe(subscriber);
      throw e;
    }
  }

  unsubscribe(subscriber: Subscriber): void {
    for (const registration of this.#registrations) {
      if (registration.subscriber !== subscriber) {
        continue;
      }
      this.#registrations.delete(registration);
      for (const channel of subscriber.channels) {
        const set = this.#byChannel.get(channel);
        set?.delete(registration);
        if (set?.size === 0) {
          this.#byChannel.delete(channel);
        }
      }
    }
  }

  /** Checks every stream's session now (a session of the login server ended: back-channel logout). */
  recheckAll(): void {
    for (const registration of [...this.#registrations]) {
      registration.subscriber.recheck?.();
    }
  }

  /** Closes the streams of a session (logout through this instance; other instances notice within 30 seconds). */
  closeSession(tokenHash: string): void {
    for (const registration of [...this.#registrations]) {
      if (registration.subscriber.tokenHash === tokenHash) {
        registration.subscriber.close();
      }
    }
  }

  /** Reads new events now (also done on every NOTIFY and every second). Resolves when done. */
  wake(): Promise<void> {
    if (this.#reading) {
      this.#readAgain = true;
      return this.#reading;
    }
    this.#reading = (async () => {
      try {
        do {
          this.#readAgain = false;
          await this.#readNew();
        } while (this.#readAgain);
      } catch (e) {
        logError(e);
      } finally {
        this.#reading = undefined;
      }
    })();
    return this.#reading;
  }

  /** Deletes events older than the retention (plus one hour of margin, docs/features/realtime.md). Returns how many. */
  async cleanup(): Promise<number> {
    const result = await this.#db.asSystem(
      (sql) =>
        sql`DELETE FROM ub.events WHERE created_at < now() - make_interval(hours => ${this.#retentionHours + 1})`,
    );
    return result.count;
  }

  /** The oldest transaction still running: every transaction below it is finished. */
  async xmin(): Promise<bigint> {
    const [row] = await this.#db.sql<{ xmin: string }[]>`
      SELECT CAST(pg_snapshot_xmin(pg_current_snapshot()) AS text) AS xmin`;
    return BigInt(row!.xmin);
  }

  async #readNew(): Promise<void> {
    if (this.#reconnected) {
      await this.#checkPositions();
      this.#reconnected = false;
    }
    if (this.#registrations.size === 0) {
      // Nobody to deliver to: skip what is already finished. A new subscriber starts at or after this position.
      const xmin = await this.xmin();
      if (xmin > this.#position.tx) {
        this.#position = { tx: xmin, id: 0n };
      }
      return;
    }
    for (;;) {
      const rows = await this.#read(this.#position, null);
      for (const event of rows) {
        this.#position = event;
        for (const registration of this.#byChannel.get(event.channel) ?? []) {
          this.#send(registration, event);
        }
      }
      if (rows.length < BATCH) {
        return;
      }
    }
  }

  /**
   * The database may have been restored to an earlier moment while it was away: its new events would then look like old
   * ones. The streams ahead of it start again, with a `resync`.
   */
  async #checkPositions(): Promise<void> {
    const xmin = await this.xmin();
    if (this.#position.tx > xmin) this.#position = { tx: xmin, id: 0n };
    for (const { position, subscriber } of [...this.#registrations]) {
      if (!position || position.tx > xmin) subscriber.close();
    }
  }

  #send(registration: Registration, event: RealtimeEvent): void {
    if (registration.buffer) {
      if (registration.buffer.length < MAX_BEHIND) registration.buffer.push(event);
      else registration.subscriber.close();
      return;
    }
    if (registration.position && comparePositions(event, registration.position) <= 0) {
      return; // already sent (replay)
    }
    registration.position = event;
    registration.subscriber.deliver(event);
  }

  /** Events after `after`, from finished transactions only, in delivery order; optionally only some channels. */
  async #read(after: Position, channels: string[] | null): Promise<RealtimeEvent[]> {
    const rows = await this.#db.asSystem(
      (sql) => sql<Row[]>`
        SELECT CAST(tx AS text) AS tx, CAST(id AS text) AS id, channel, event, payload
        FROM ub.events
        WHERE (tx, id) > (CAST(${after.tx.toString()} AS xid8), CAST(${after.id.toString()} AS bigint))
          AND tx < pg_snapshot_xmin(pg_current_snapshot())
          ${channels ? sql`AND channel = ANY(${channels})` : sql``}
        ORDER BY events.tx, events.id -- the numbers, not the texts selected above
        LIMIT ${BATCH}`,
    );
    return rows.map((row) => ({
      tx: BigInt(row.tx),
      id: BigInt(row.id),
      channel: row.channel,
      event: row.event,
      payload: row.payload,
    }));
  }
}

function logError(e: unknown): void {
  console.error('Unobase: realtime:', e);
}
