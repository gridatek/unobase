import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

import type { Sessions } from '../auth/sessions.ts';
import { readToken, sessionKey } from '../auth/tokens.ts';
import type { UnobaseConfig } from '../config.ts';
import { type UnobaseEnv, requireUser, sqlOptions } from '../context.ts';
import type { AsUserOptions, Db } from '../db.ts';
import { ApiError } from '../errors.ts';
import { isValidChannel, MAX_CHANNELS, mayUse, storedChannel } from './channels.ts';
import type { RealtimeEvent, RealtimeHub, Subscriber } from './hub.ts';
import { formatPosition, parsePosition, type Position } from './position.ts';

const HEARTBEAT_MS = 25_000;
const CHECK_MS = 30_000;
/** A client this many events behind is disconnected; it resumes from its last position. */
const MAX_PENDING = 1000;

export interface RealtimeTiming {
  heartbeatMs?: number;
  checkMs?: number;
}

/**
 * `GET /realtime/events`: stored events over Server-Sent Events, docs/realtime.md.
 * Login required; `?channels=user,project:42` (default `user`); `Last-Event-ID` resumes.
 */
export function realtimeRoutes(
  app: Hono<UnobaseEnv>,
  deps: { db: Db; sessions: Sessions; hub: RealtimeHub; config: UnobaseConfig },
  timing: RealtimeTiming = {},
): void {
  const { db, sessions, hub, config } = deps;
  const heartbeatMs = timing.heartbeatMs ?? HEARTBEAT_MS;
  const checkMs = timing.checkMs ?? CHECK_MS;

  app.get('/realtime/events', async (c) => {
    const user = requireUser(c);
    if (!hub.enabled) {
      throw ApiError.notFound('Realtime is not set up: the database has no ub_realtime schema');
    }
    const token = readToken(c, config.auth.cookieName) ?? '';
    // Client names (as sent back in each event) → stored names.
    const names = parseChannels(c.req.query('channels'));
    const stored = new Map<string, string>(names.map((name) => [storedChannel(name, user.id), name]));
    if (!(await authorized(db, user.id, names, sqlOptions(c)))) {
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
        tokenHash: sessionKey(token),
        recheck: () => checkNow(),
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
      // Still logged in, and still allowed on every channel? Otherwise close: the reconnect gets 401 or 403. In external
      // mode, the access token expires: the client reconnects with its new one (docs/external-auth.md).
      const checkNow = () => {
        void (async () => {
          const current = await sessions.session(token);
          if (
            !current ||
            current.user.id !== user.id ||
            !(await authorized(db, user.id, names, { twoFactor: current.twoFactor, roles: current.tokenRoles }))
          ) {
            close();
          }
        })().catch(close);
      };
      const check = setInterval(checkNow, checkMs);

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
    if (!isValidChannel(name)) {
      throw ApiError.badRequest('invalid_channel', `Invalid channel name: ${String(name).slice(0, 200)}`);
    }
  }
  return names;
}

/** True when the user may subscribe to every channel. */
async function authorized(db: Db, userId: string, names: string[], options: AsUserOptions): Promise<boolean> {
  for (const name of names) {
    if (!(await mayUse(db, userId, name, options))) return false;
  }
  return true;
}
