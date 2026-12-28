import type { Db } from '@unobase/core';
import { logError as log } from '@unobase/core/internal';
import { comparePositions, parsePosition, type Position } from './position.ts';

/** The notification `ub.publish()` sends at commit to wake the backends (it carries no data). */
const WAKE_CHANNEL = 'unobase_realtime';
const POLL_MS = 1000;
const BATCH = 500;
/** With this many new messages waiting for the end of its replay, a connection is closed; it resumes from its last position. */
const MAX_BEHIND = 1000;

/** How far the messages were read, and when, by the database's clock. */
interface Read extends Position {
  at: string;
}

/** A message of `ub.publish()`, as read from `ub.events`. */
export interface SavedMessage extends Read {
  /** The stored channel, e.g. `user:<id>` or `project:42`. */
  channel: string;
  event: string;
  payload: unknown;
}

/** A connection in a channel: where to send its saved messages. */
export interface Subscriber {
  /** Its stored name (`user:<id>`, `project:42`). */
  readonly channel: string;
  /** Called in delivery order, once per message after the subscriber's position. */
  deliver(message: SavedMessage): void;
  /** Resolves when what was delivered has left for the client, or the client is gone. */
  drained(): Promise<void>;
  /** Closes the connection: the client comes back, from its last position. */
  close(): void;
}

interface Registration {
  subscriber: Subscriber;
  /** The last message sent (or the start position): later ones only. */
  position: Position | null;
  /** While the subscriber replays from the database, new messages wait here. */
  buffer: SavedMessage[] | null;
}

interface Row {
  tx: string;
  id: string;
  channel: string;
  event: string;
  payload: unknown;
  at: string;
}

/**
 * Delivers the saved messages to this backend instance's connections, docs/features/realtime.md:
 *
 * - one dedicated `LISTEN` connection, woken by `ub.publish()` at commit, plus a check every second;
 * - messages read in `(tx, id)` order from finished transactions only (`tx` below the snapshot's `xmin`), so none is
 *   skipped, even one committed late by a slow transaction;
 * - each subscriber first replays from its own position (resume), with new messages buffered meanwhile, then gets
 *   those after its position: never twice, never out of order;
 * - deletes messages older than the retention, at start and every hour.
 */
export class SavedMessages {
  readonly #db: Db;
  readonly #retentionHours: number;
  /** The last message read (or `(xmin, 0)` when there were no subscribers). */
  #position: Read = { tx: 0n, id: 0n, at: '-infinity' };
  /** A join can see the database further ahead than delivery, even when no messages have been saved. */
  #observed: Read = this.#position;
  readonly #registrations = new Map<Subscriber, Registration>();
  readonly #byChannel = new Map<string, Set<Registration>>();
  #reading: Promise<void> | undefined;
  #readAgain = false;
  #listening = false;
  /** What was read when the `LISTEN` connection was lost: the database may be another one since. */
  #lost: Read | undefined;
  /** The database was restored: from which position on its messages are others, and when that was seen. */
  #restored: { from: Position; seenAt: number } | undefined;
  #timers: NodeJS.Timeout[] = [];
  #unlisten: (() => Promise<void>) | undefined;

  constructor(db: Db, options: { retentionHours: number }) {
    this.#db = db;
    this.#retentionHours = options.retentionHours;
  }

  /** Starts listening. Messages published from now on are delivered. */
  async start(): Promise<void> {
    this.#position = await this.#now();
    const listener = await this.#db.sql.listen(
      WAKE_CHANNEL,
      () => this.wake(),
      // Also called after the dedicated connection reconnects: catch up on what was published meanwhile.
      () => {
        this.#listening = true;
        // A poll may have succeeded before the database was restored. Check again when LISTEN returns.
        this.#lost ??= { ...this.#furthest() };
        void this.wake();
      },
      () => {
        if (!this.#listening) return; // a failed retry must not interrupt a poll
        this.#listening = false;
        this.#lost = { ...(this.#lost ?? this.#furthest()) };
      },
    );
    this.#unlisten = () => listener.unlisten();
    this.#timers.push(setInterval(() => this.wake(), POLL_MS));
    const cleanup = () => void this.#cleanup().catch(logError);
    cleanup();
    this.#timers.push(setInterval(cleanup, 60 * 60 * 1000));
    for (const timer of this.#timers) {
      timer.unref();
    }
  }

  /** Stops listening. */
  async stop(): Promise<void> {
    for (const timer of this.#timers) {
      clearInterval(timer);
    }
    this.#timers = [];
    await this.#unlisten?.().catch(() => undefined);
    this.#unlisten = undefined;
    await this.#reading;
  }

  /**
   * Adds a subscriber: replays what came after `last` (the position its client gives back), or starts from now, then
   * delivers what is new. When the position is unknown, expired or from another database, call `afterResync`
   * only once the client has been told to reload. Until then a new position would hide the gap on retry.
   */
  async subscribe(subscriber: Subscriber, last?: string): Promise<{ position: Position; afterResync?: () => void }> {
    const registration: Registration = { subscriber, position: null, buffer: [] };
    this.#registrations.set(subscriber, registration);
    let set = this.#byChannel.get(subscriber.channel);
    if (!set) this.#byChannel.set(subscriber.channel, (set = new Set()));
    set.add(registration);

    try {
      // Everything not finished now is still to come, and will be read by #readNew.
      const now = await this.#now();
      if (now.tx > this.#observed.tx) this.#observed = now;
      const parsed = parsePosition(last);
      const known =
        parsed &&
        parsed.sentAt * 1000 >= Date.now() - this.#retentionHours * 3_600_000 &&
        parsed.position.tx <= now.tx &&
        !(this.#restored && parsed.sentAt * 1000 <= this.#restored.seenAt && comparePositions(parsed.position, this.#restored.from) > 0);
      let position: Position = known ? parsed.position : now;
      for (let more = !!known; more; ) {
        const rows = await this.#read(position, subscriber.channel);
        const lastRead = rows.at(-1);
        if (lastRead && comparePositions(lastRead, this.#observed) > 0) this.#observed = lastRead;
        for (const message of rows) {
          subscriber.deliver(message);
          position = message;
        }
        // At the client's pace: a long replay isn't falling behind.
        await subscriber.drained();
        more = rows.length === BATCH && this.#registrations.has(subscriber); // not closed meanwhile
      }
      registration.position = position;
      if (last !== undefined && !known) return { position, afterResync: () => this.#live(registration) };
      this.#live(registration);
      return { position: registration.position };
    } catch (e) {
      this.unsubscribe(subscriber);
      throw e;
    }
  }

  /** Send what arrived during the replay or while waiting for the resync reply, in order. */
  #live(registration: Registration): void {
    const buffered = registration.buffer ?? [];
    registration.buffer = null;
    for (const message of buffered) this.#send(registration, message);
  }

  unsubscribe(subscriber: Subscriber): void {
    const registration = this.#registrations.get(subscriber);
    if (!registration) return;
    this.#registrations.delete(subscriber);
    const set = this.#byChannel.get(subscriber.channel);
    set?.delete(registration);
    if (set?.size === 0) this.#byChannel.delete(subscriber.channel);
  }

  /** Reads new messages now (also done on every NOTIFY and every second). Resolves when done. */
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

  /** Deletes messages older than the retention (plus one hour of margin, docs/features/realtime.md). */
  async #cleanup(): Promise<void> {
    await this.#db.asSystem(
      (sql) =>
        sql`DELETE FROM ub.events WHERE created_at < now() - make_interval(hours => ${this.#retentionHours + 1})`,
    );
  }

  /** Before every message still to come: at the oldest transaction still running, those below it are finished. */
  async #now(): Promise<Read> {
    const [row] = await this.#db.sql<{ xmin: string; at: string }[]>`
      SELECT CAST(pg_snapshot_xmin(pg_current_snapshot()) AS text) AS xmin, CAST(clock_timestamp() AS text) AS at`;
    return { tx: BigInt(row!.xmin), id: 0n, at: row!.at };
  }

  /** How far the database got, independently of how far delivery got. */
  #furthest(): Read {
    return comparePositions(this.#observed, this.#position) > 0 ? this.#observed : this.#position;
  }

  async #readNew(): Promise<void> {
    const lost = this.#lost;
    // A poll can reach the restored database before LISTEN does. Check before delivering even one later message.
    if (lost || !this.#listening) {
      await this.#checkRestored(lost ?? this.#furthest());
      if (this.#lost !== lost) return; // lost again meanwhile
      this.#lost = undefined;
    }
    if (this.#registrations.size === 0) {
      // Nobody to deliver to: skip what is already finished. A new subscriber starts at or after this position.
      const now = await this.#now();
      if (this.#lost) return;
      if (now.tx > this.#position.tx) this.#position = now;
      return;
    }
    for (;;) {
      const rows = await this.#read(this.#position, null);
      if (this.#lost) return; // check the database before using a batch read across a disconnect
      for (const message of rows) {
        this.#position = message;
        for (const registration of this.#byChannel.get(message.channel) ?? []) {
          this.#send(registration, message);
        }
      }
      if (rows.length < BATCH) {
        return;
      }
    }
  }

  /**
   * The database may have been restored to an earlier moment while it was away. Its new messages then have numbers that were
   * read already: they are read again from the first one. The connections ahead of it start again, with a `resync`.
   */
  async #checkRestored(lost: Read): Promise<void> {
    const now = await this.#now();
    // Saved since, with a number read before: in the same database, there is none. By then it may count further than `lost`.
    const [first] = await this.#db.asSystem(
      (sql) => sql<{ tx: string }[]>`
        SELECT CAST(tx AS text) AS tx
        FROM ub.events
        WHERE created_at > CAST(${lost.at} AS timestamptz)
          AND (tx, id) <= (CAST(${lost.tx.toString()} AS xid8), CAST(${lost.id.toString()} AS bigint))
        ORDER BY events.tx
        LIMIT 1`,
    );
    if (!first && now.tx >= lost.tx) return;
    const tx = first && BigInt(first.tx) < now.tx ? BigInt(first.tx) : now.tx;
    const from = { ...now, tx };
    // A recent join can be ahead while delivery is still behind. Never skip forward over unread messages.
    if (comparePositions(from, this.#position) < 0) this.#position = from;
    this.#observed = now;
    this.#restored = { from, seenAt: Date.now() };
    for (const { position, subscriber } of [...this.#registrations.values()]) {
      if (!position || comparePositions(position, from) > 0) subscriber.close();
    }
  }

  #send(registration: Registration, message: SavedMessage): void {
    if (registration.buffer) {
      if (registration.buffer.length < MAX_BEHIND) registration.buffer.push(message);
      else registration.subscriber.close();
      return;
    }
    if (registration.position && comparePositions(message, registration.position) <= 0) {
      return; // already sent (replay)
    }
    registration.position = message;
    registration.subscriber.deliver(message);
  }

  /** What came after `after`, from finished transactions only, in delivery order; optionally in one channel only. */
  async #read(after: Position, channel: string | null): Promise<SavedMessage[]> {
    const rows = await this.#db.asSystem(
      (sql) => sql<Row[]>`
        SELECT CAST(tx AS text) AS tx, CAST(id AS text) AS id, channel, event, payload, CAST(clock_timestamp() AS text) AS at
        FROM ub.events
        WHERE (tx, id) > (CAST(${after.tx.toString()} AS xid8), CAST(${after.id.toString()} AS bigint))
          AND tx < pg_snapshot_xmin(pg_current_snapshot())
          ${channel ? sql`AND channel = ${channel}` : sql``}
        ORDER BY events.tx, events.id -- the numbers, not the texts selected above
        LIMIT ${BATCH}`,
    );
    return rows.map((row) => ({
      tx: BigInt(row.tx),
      id: BigInt(row.id),
      channel: row.channel,
      event: row.event,
      payload: row.payload,
      at: row.at,
    }));
  }
}

const logError = (e: unknown): void => log('realtime', e);
