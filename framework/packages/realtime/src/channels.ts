import type { AsUserOptions, Db } from '@unobase/core';

/** Same rule as `ub_realtime.publish()` (R__…_realtime_publish.sql). */
const CHANNEL = /^[A-Za-z0-9_-]+(:[A-Za-z0-9_.-]+)*$/;
/** Same rule as event names in `ub_realtime.publish()`. */
const EVENT = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
/** Channels per SSE stream, and per WebSocket. */
export const MAX_CHANNELS = 20;
/** Largest payload, in bytes of JSON (the same as `ub_realtime.publish()`). */
export const MAX_PAYLOAD_BYTES = 4096;

export function isValidChannel(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 200 && CHANNEL.test(name);
}

export function isValidEvent(name: unknown): name is string {
  return typeof name === 'string' && EVENT.test(name);
}

/** The stored name of a channel: `user` is the user's own, `user:<id>`. */
export function storedChannel(name: string, userId: string): string {
  return name === 'user' ? `user:${userId}` : name;
}

/**
 * Whether the user may subscribe to (or join) a channel (docs/features/realtime.md, "Channels"): `user` always, `user:<id>`
 * never (only through `user`), others when `protected.realtime_authorize(channel)`, run as the user, returns true.
 */
export async function mayUse(db: Db, userId: string, name: string, options?: AsUserOptions): Promise<boolean> {
  if (name === 'user') return true;
  if (name.startsWith('user:')) return false;
  try {
    const [row] = await db.asUser(
      userId,
      (sql) => sql<{ ok: boolean | null }[]>`SELECT protected.realtime_authorize(${name}) AS ok`,
      options,
    );
    return row?.ok === true;
  } catch (e) {
    // No protected.realtime_authorize (the project's hook, docs/features/realtime.md): only `user` is allowed.
    const code = (e as { code?: string }).code;
    if (code === '42883' || code === '3F000') return false;
    throw e;
  }
}
