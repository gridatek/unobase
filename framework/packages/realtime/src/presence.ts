import type { Db } from '@unobase/core';
import { logError } from '@unobase/core/internal';

/** How often this instance refreshes its members. */
const REFRESH_MS = 20_000;
/** Members not seen for that long are removed. */
const EXPIRY_SECONDS = (REFRESH_MS * 3) / 1000;
/** Below PostgreSQL's 8000 bytes for a notification, with room for the rest of it. */
const MAX_RELAY_BYTES = 7000;

/** A member of a channel (docs/features/realtime.md, "Who is there"): a connection that tracked, with its state. */
export interface Member {
  key: string;
  user: string;
  state: unknown;
}

export type Leave = Omit<Member, 'state'>;

type InChannel<T> = T & { channel: string };

/** Who came or has a new state (`j`), and who left (`l`), as the other instances get it. */
export interface PresenceRelay {
  t: 'p';
  c: string;
  j: Member[];
  l: Leave[];
}

interface PresenceListener {
  /** For this instance's connections. */
  changed(channel: string, joins: Member[], leaves: Leave[]): void;
  /** For the other instances: in several parts when it doesn't fit in one. */
  relay(change: PresenceRelay): Promise<void>;
}

/**
 * Who is there, on every backend instance: a row of `ub.presence` for each member. An instance refreshes its own, and removes
 * those nobody refreshes anymore, of a backend that crashed.
 */
export class Presence {
  readonly #db: Db;
  readonly #listener: PresenceListener;
  /** This instance's. */
  readonly #mine = new Map<string, InChannel<Member>>();
  /** A quick untrack and track must not let the earlier deletion remove the new state. */
  readonly #leaving = new Map<string, Promise<void>>();
  #refreshing: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(db: Db, listener: PresenceListener) {
    this.#db = db;
    this.#listener = listener;
  }

  start(): void {
    this.#timer = setInterval(() => void this.refresh(), REFRESH_MS).unref();
  }

  /** Removes this instance's members, and stops. */
  async stop(): Promise<void> {
    clearInterval(this.#timer);
    const mine = [...this.#mine.values()];
    this.#mine.clear();
    await this.#refreshing;
    await Promise.all(this.#leaving.values());
    if (mine.length > 0) await this.#remove(mine).catch(() => undefined);
  }

  /** The members of channels, on every instance. */
  async members(channels: string[]): Promise<Map<string, Member[]>> {
    const rows = await this.#db.sql<InChannel<Member>[]>`
      SELECT channel, connection_id::text AS key, user_id::text AS user, state FROM ub.presence
      WHERE channel = ANY(${channels}) AND seen_at > now() - make_interval(secs => ${EXPIRY_SECONDS})
      ORDER BY seen_at`;
    const members = new Map<string, Member[]>(channels.map((channel) => [channel, []]));
    for (const { channel, ...member } of rows) members.get(channel)!.push(member);
    return members;
  }

  /** Shows a member, or its new state. `stays`, asked once it is written: false when it left, or was refused, meanwhile. */
  async show(channel: string, member: Member, stays: () => boolean): Promise<void> {
    const { key, user, state } = member;
    const id = mineKey(channel, key);
    const leaving = this.#leaving.get(id);
    if (leaving) await leaving;
    await this.#db.sql`
      INSERT INTO ub.presence (channel, connection_id, user_id, state)
      VALUES (${channel}, ${key}, ${user}, CAST(${JSON.stringify(state)} AS text)::jsonb)
      ON CONFLICT (channel, connection_id) DO UPDATE SET state = EXCLUDED.state, seen_at = now()`;
    if (!stays()) {
      await this.#delete([{ channel, key }]);
      return;
    }
    this.#mine.set(id, { channel, ...member });
    await this.#tell(channel, [member], []);
  }

  /** Doesn't show it anymore, if it was. */
  hide(channel: string, key: string): void {
    const id = mineKey(channel, key);
    const member = this.#mine.get(id);
    if (!member) return;
    this.#mine.delete(id);
    const leaving = this.#remove([member])
      .catch((e: unknown) => logError('realtime presence', e))
      .finally(() => this.#leaving.delete(id));
    this.#leaving.set(id, leaving);
  }

  /**
   * Refreshes the last seen of this instance's members (adding back, and announcing, any removed meanwhile), then removes the
   * members of every instance not seen for 3 refresh periods, and announces them. Runs on a timer.
   */
  refresh(): Promise<void> {
    this.#refreshing ??= this.#refresh().finally(() => (this.#refreshing = undefined));
    return this.#refreshing;
  }

  async #refresh(): Promise<void> {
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
          if (inserted && this.#mine.has(mineKey(channel, key))) await this.#tell(channel, [{ key, user, state }], []);
        }
      }
      await this.#tellGone(await this.#db.sql<InChannel<Leave>[]>`
        DELETE FROM ub.presence
        WHERE seen_at < now() - make_interval(secs => ${EXPIRY_SECONDS})
        RETURNING channel, connection_id::text AS key, user_id::text AS user`);
    } catch (e) {
      logError('realtime presence refresh', e);
    }
  }

  async #remove(members: InChannel<Leave>[]): Promise<void> {
    // A refresh that still has these members in its snapshot could insert them again after the delete.
    await this.#refreshing;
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

  /** This instance's connections, then the other instances. */
  async #tell(channel: string, joins: Member[], leaves: Leave[]): Promise<void> {
    this.#listener.changed(channel, joins, leaves);
    let part: PresenceRelay = { t: 'p', c: channel, j: [], l: [] };
    const parts = [part];
    for (const [list, members] of [['j', joins], ['l', leaves]] as const) {
      for (const member of members) {
        if (part.j.length + part.l.length > 0 && bytes(part) + bytes(member) > MAX_RELAY_BYTES) {
          parts.push((part = { t: 'p', c: channel, j: [], l: [] }));
        }
        (part[list] as Leave[]).push(member);
      }
    }
    for (const each of parts) await this.#listener.relay(each);
  }
}

/** A connection is a member once in each channel. */
const mineKey = (channel: string, key: string) => `${channel} ${key}`;
const bytes = (value: object) => Buffer.byteLength(JSON.stringify(value), 'utf8');
