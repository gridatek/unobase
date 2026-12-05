import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

import type { AuthService } from '../auth/service.ts';
import { hashToken, readToken } from '../auth/tokens.ts';
import type { UnobaseConfig } from '../config.ts';
import { type UnobaseEnv, requireUser } from '../context.ts';
import type { Db } from '../db.ts';
import { ApiError } from '../errors.ts';
import type { RealtimeEvent, RealtimeHub, Subscriber } from './hub.ts';
import { formatPosition, parsePosition, type Position } from './position.ts';

/** Same rule as `realtime.publish()` (R__…_realtime_publish.sql). */
const CHANNEL = /^[A-Za-z0-9_-]+(:[A-Za-z0-9_.-]+)*$/;
const MAX_CHANNELS = 20;
const HEARTBEAT_MS = 25_000;
const CHECK_MS = 30_000;
/** A client this many events behind is disconnected; it resumes from its last position. */
const MAX_PENDING = 1000;

export interface RealtimeTiming {
  heartbeatMs?: number;
  checkMs?: number;
}

/**
 * `GET /realtime/events` (RealtimeController.java): stored events over Server-Sent Events, docs/realtime.md.
 * Login required; `?channels=user,project:42` (default `user`); `Last-Event-ID` resumes.
 */
export function realtimeRoutes(
  app: Hono<UnobaseEnv>,
  deps: { db: Db; auth: AuthService; hub: RealtimeHub; config: UnobaseConfig },
  timing: RealtimeTiming = {},
): void {
  const { db, auth, hub, config } = deps;
  const heartbeatMs = timing.heartbeatMs ?? HEARTBEAT_MS;
  const checkMs = timing.checkMs ?? CHECK_MS;

  app.get('/realtime/events', async (c) => {
    const user = requireUser(c);
    if (!hub.enabled) {
      throw ApiError.notFound('Realtime is not set up: the database has no realtime schema');
    }
    const token = readToken(c, config.auth.cookieName) ?? '';
    // Client names (as sent back in each event) → stored names.
    const names = parseChannels(c.req.query('channels'));
    const stored = new Map<string, string>(names.map((name) => [name === 'user' ? `user:${user.id}` : name, name]));
    if (!(await authorized(db, user.id, names))) {
      throw new ApiError(403, 'channel_forbidden', 'Not allowed to subscribe to one of these channels');
    }

    // Resume: a valid, recent position replays what was missed; anything else starts from now with `resync`.
    const lastEventId = c.req.header('Last-Event-ID');
    const parsed = parsePosition(lastEventId);
    const fresh = parsed && parsed.sentAt * 1000 >= Date.now() - config.realtime.retentionHours * 3_600_000;
    const resync = lastEventId !== undefined && lastEventId !== '' && !fresh;
    const from: Position | null = fresh ? parsed.position : null;

    c.header('X-Accel-Buffering', 'no'); // nginx: send each event right away
    return streamSSE(c, async (stream) => {
      let closed = false;
      let pending = 0;
      let writing: Promise<unknown> = Promise.resolve();
      let finish!: () => void;
      const done = new Promise<void>((resolve) => (finish = resolve));

      // Writes run one after the other, in the order they were asked.
      const write = (work: () => Promise<unknown>) => {
        if (closed) return;
        pending++;
        writing = writing.then(async () => {
          try {
            if (!closed) await work();
          } catch {
            close();
          } finally {
            pending--;
          }
        });
      };
      const close = () => {
        if (closed) return;
        closed = true;
        hub.unsubscribe(subscriber);
        clearInterval(heartbeat);
        clearInterval(check);
        void writing.finally(() => stream.close()).finally(finish);
      };
      const subscriber: Subscriber = {
        channels: new Set(stored.keys()),
        tokenHash: hashToken(token),
        deliver: (event: RealtimeEvent) => {
          if (pending >= MAX_PENDING) {
            close(); // too slow: it will resume from its last position
            return;
          }
          const data = JSON.stringify({
            channel: stored.get(event.channel),
            event: event.event,
            payload: event.payload,
          });
          const id = formatPosition(event);
          write(() => stream.writeSSE({ event: 'event', id, data }));
        },
        close,
      };

      stream.onAbort(close);
      const heartbeat = setInterval(() => write(() => stream.write(': ping\n\n')), heartbeatMs);
      // Still logged in, and still allowed on every channel? Otherwise close: the reconnect gets 401 or 403.
      const check = setInterval(() => {
        void (async () => {
          const current = await auth.findSession(token);
          if (!current || current.id !== user.id || !(await authorized(db, user.id, names))) close();
        })().catch(close);
      }, checkMs);

      write(() => stream.write('retry: 2000\n\n'));
      if (resync) {
        write(() => stream.writeSSE({ event: 'resync', data: '{}' }));
      }
      try {
        const position = await hub.subscribe(subscriber, from);
        write(() =>
          stream.writeSSE({
            event: 'ready',
            id: formatPosition(position),
            data: JSON.stringify({ channels: names }),
          }),
        );
      } catch (e) {
        console.error('Unobase: realtime:', e);
        close();
      }
      await done;
    });
  });
}

/** The requested channels, without duplicates; 400 `invalid_channel` if malformed, too many, or `user:<id>`. */
export function parseChannels(raw: string | undefined): string[] {
  const names = [...new Set((raw === undefined || raw.trim() === '' ? 'user' : raw).split(',').map((s) => s.trim()))];
  if (names.length > MAX_CHANNELS) {
    throw ApiError.badRequest('invalid_channel', `At most ${MAX_CHANNELS} channels per stream`);
  }
  for (const name of names) {
    if (name.length > 200 || !CHANNEL.test(name)) {
      throw ApiError.badRequest('invalid_channel', `Invalid channel name: ${name.slice(0, 200)}`);
    }
  }
  return names;
}

/** True when the user may subscribe to every channel: `user` always, others by `realtime.authorize()` (as the user). */
async function authorized(db: Db, userId: string, names: string[]): Promise<boolean> {
  for (const name of names) {
    if (name === 'user') continue;
    if (name.startsWith('user:')) return false; // only through `user`, never another user's
    try {
      const [row] = await db.asUser(
        userId,
        (sql) => sql<{ ok: boolean | null }[]>`SELECT realtime.authorize(${name}) AS ok`,
      );
      if (row?.ok !== true) return false;
    } catch (e) {
      // No authorize function (or no realtime schema): only `user` is allowed.
      const code = (e as { code?: string }).code;
      if (code === '42883' || code === '3F000') return false;
      throw e;
    }
  }
  return true;
}
