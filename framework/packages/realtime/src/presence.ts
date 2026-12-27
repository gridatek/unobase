import { randomUUID } from 'node:crypto';

import type { Db } from '@unobase/core';
import { logError } from '@unobase/core/internal';

/** The notification that tells the other backend instances who came and who left. */
const PRESENCE_CHANNEL = 'unobase_realtime_presence';
/** Below PostgreSQL's 8000 bytes, with room for the rest of the notification. */
const MAX_MEMBERS_BYTES = 7000;

/** A member of a channel (docs/features/realtime.md, "Who is there"): a connection that tracked, with its state. */
export interface Member {
  key: string;
  user: string;
  state: unknown;
}

export type Leave = Omit<Member, 'state'>;

type InChannel<T> = T & { channel: string };

interface Notified {
  /** The sending instance, which already told its own connections. */
  from: string;
  channel: string;
  joins: Member[];
  leaves: Leave[];
}

/** What this instance's connections have to hear. */
interface PresenceListener {
  /** Who came or has a new state, and who left, whatever their instance. */
  changed(channel: string, joins: Member[], leaves: Leave[]): void;
  /** Changes may have been missed: the members have to be read again. */
  missed(): void;
}

/**
 * Who is there, on every backend instance: a row of `ub.presence` for each member. An instance refreshes its own, and removes
 * those nobody refreshes anymore, of a backend that crashed.
 */
export class Presence {
  readonly #db: Db;
  readonly #refreshMs: number;
  readonly #listener: PresenceListener;
  readonly #instance = randomUUID();
  /** This instance's. */
  readonly #mine = new Map<string, InChannel<Member>>();
  #timer: NodeJS.Timeout | undefined;
  #unlisten: (() => Promise<void>) | undefined;

  constructor(db: Db, refreshMs: number, listener: PresenceListener) {
    this.#db = db;
    this.#refreshMs = refreshMs;
    this.#listener = listener;
  }

  async start(): Promise<void> {
    const listener = await this.#db.sql.listen(
      PRESENCE_CHANNEL,
      (text) => {
        try {
          const { from, channel, joins, leaves } = JSON.parse(text) as Notified;
          if (from !== this.#instance) this.#listener.changed(channel, joins, leaves);
        } catch (e) {
          logError('realtime presence', e);
        }
      },
      // Also called after the dedicated connection reconnects.
      () => this.#listener.missed(),
    );
    this.#unlisten = () => listener.unlisten();
    this.#timer = setInterval(() => void this.refresh(), this.#refreshMs).unref();
  }

  /** Removes this instance's members, and stops. */
  async stop(): Promise<void> {
    clearInterval(this.#timer);
    const mine = [...this.#mine.values()];
    this.#mine.clear();
    if (mine.length > 0) await this.#remove(mine).catch(() => undefined);
    await this.#unlisten?.().catch(() => undefined);
    this.#unlisten = undefined;
  }

  /** The members of channels, on every instance. */
  async members(channels: string[]): Promise<Map<string, Member[]>> {
    const rows = await this.#db.sql<InChannel<Member>[]>`
      SELECT channel, connection_id::text AS key, user_id::text AS user, state FROM ub.presence
      WHERE channel = ANY(${channels}) AND seen_at > now() - make_interval(secs => ${this.#expirySeconds})
      ORDER BY seen_at`;
    const members = new Map<string, Member[]>(channels.map((channel) => [channel, []]));
    for (const { channel, ...member } of rows) members.get(channel)!.push(member);
    return members;
  }

  /** Shows a member, or its new state. `stays`, asked once it is written: false when it left, or was refused, meanwhile. */
  async show(channel: string, member: Member, stays: () => boolean): Promise<void> {
    const { key, user, state } = member;
    await this.#db.sql`
      INSERT INTO ub.presence (channel, connection_id, user_id, state)
      VALUES (${channel}, ${key}, ${user}, CAST(${JSON.stringify(state)} AS text)::jsonb)
      ON CONFLICT (channel, connection_id) DO UPDATE SET state = EXCLUDED.state, seen_at = now()`;
    if (!stays()) {
      await this.#delete([{ channel, key }]);
      return;
    }
    this.#mine.set(mineKey(channel, key), { channel, ...member });
    await this.#tell(channel, [member], []);
  }

  /** Doesn't show it anymore, if it was. */
  hide(channel: string, key: string): void {
    const member = this.#mine.get(mineKey(channel, key));
    if (!member) return;
    this.#mine.delete(mineKey(channel, key));
    this.#remove([member]).catch((e: unknown) => logError('realtime presence', e));
  }

  /**
   * Refreshes the last seen of this instance's members (adding back, and announcing, any removed meanwhile), then removes the
   * members of every instance not seen for 3 refresh periods, and announces them. Runs on a timer.
   */
  async refresh(): Promise<void> {
    try {
      const mine = [...this.#mine.values()];
      if (mine.length > 0) {
        const refreshed = await this.#db.sql<(InChannel<Member> & { inserted: boolean })[]>`
          INSERT INTO ub.presence (channel, connection_id, user_id, state)
          SELECT t.channel, t.connection_id, t.user_id, t.state::jsonb
          FROM unnest(${mine.map((m) => m.channel)}::text[], ${mine.map((m) => m.key)}::uuid[],
                      ${mine.map((m) => m.user)}::uuid[], ${mine.map((m) => JSON.stringify(m.state))}::text[])
               AS t(channel, connection_id, user_id, state)
          WHERE EXISTS (SELECT 1 FROM ub.users u WHERE u.id = t.user_id)
          ON CONFLICT (channel, connection_id) DO UPDATE SET seen_at = now()
          RETURNING channel, connection_id::text AS key, user_id::text AS user, state, (xmax = 0) AS inserted`;
        for (const { channel, key, user, state, inserted } of refreshed) {
          if (inserted) await this.#tell(channel, [{ key, user, state }], []);
        }
      }
      await this.#tellGone(await this.#db.sql<InChannel<Leave>[]>`
        DELETE FROM ub.presence
        WHERE seen_at < now() - make_interval(secs => ${this.#expirySeconds})
        RETURNING channel, connection_id::text AS key, user_id::text AS user`);
    } catch (e) {
      logError('realtime presence refresh', e);
    }
  }

  get #expirySeconds(): number {
    return (this.#refreshMs * 3) / 1000;
  }

  async #remove(members: InChannel<Leave>[]): Promise<void> {
    try {
      await this.#delete(members);
    } finally {
      // Even when the database is unreachable: the rows then expire (and are announced again, which is harmless).
      await this.#tellGone(members);
    }
  }

  async #delete(members: { channel: string; key: string }[]): Promise<void> {
    await this.#db.sql`
      DELETE FROM ub.presence
      WHERE (channel, connection_id) IN (
        SELECT * FROM unnest(${members.map((m) => m.channel)}::text[], ${members.map((m) => m.key)}::uuid[]))`;
  }

  async #tellGone(members: InChannel<Leave>[]): Promise<void> {
    for (const [channel, gone] of Map.groupBy(members, (member) => member.channel)) {
      await this.#tell(channel, [], gone.map(({ key, user }) => ({ key, user })));
    }
  }

  /** This instance's connections, then the other instances: in several notifications when it doesn't fit in one. */
  async #tell(channel: string, joins: Member[], leaves: Leave[]): Promise<void> {
    this.#listener.changed(channel, joins, leaves);
    const empty = (): Notified => ({ from: this.#instance, channel, joins: [], leaves: [] });
    let last = empty();
    const notified = [last];
    for (const [list, members] of [['joins', joins], ['leaves', leaves]] as const) {
      for (const member of members) {
        const isEmpty = last.joins.length + last.leaves.length === 0;
        if (!isEmpty && bytes(last) + bytes(member) > MAX_MEMBERS_BYTES) notified.push((last = empty()));
        (last[list] as Leave[]).push(member);
      }
    }
    for (const each of notified) await this.#db.sql.notify(PRESENCE_CHANNEL, JSON.stringify(each));
  }
}

/** A connection is a member once in each channel. */
const mineKey = (channel: string, key: string) => `${channel} ${key}`;
const bytes = (value: object) => Buffer.byteLength(JSON.stringify(value), 'utf8');
