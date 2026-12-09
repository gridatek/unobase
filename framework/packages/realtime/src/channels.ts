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

/**
 * The presence state to store for a member (docs/features/realtime.md, "Presence"): what
 * `protected.realtime_presence_state(channel, state)`, run as the user, returns, so that the project can replace what
 * the page says with checked facts (`ub_auth.has_role(…)`); `null`: refused. Without that hook: the state as sent.
 * A hook that fails (a function it calls is missing, another signature) throws: the state is never taken as sent then.
 */
export async function presenceState(
  db: Db,
  userId: string,
  name: string,
  state: unknown,
  options?: AsUserOptions,
): Promise<{ state: unknown } | null> {
  return db.asUser(
    userId,
    async (sql) => {
      // Any function of that name, whatever its arguments: one written with others must fail, not be skipped.
      const [hook] = await sql<{ found: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'protected' AND p.proname = 'realtime_presence_state') AS found`;
      if (!hook?.found) return { state };
      const [row] = await sql<{ state: unknown }[]>`
        SELECT protected.realtime_presence_state(${name}, CAST(${JSON.stringify(state)} AS text)::jsonb) AS state`;
      return row?.state === null || row?.state === undefined ? null : { state: row.state };
    },
    options,
  );
}
