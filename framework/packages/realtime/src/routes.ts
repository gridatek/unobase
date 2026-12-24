import { ApiError, type AsUserOptions, type Db, type UnobaseConfig } from '@unobase/core';
import { readToken, requireUser, type Router, sessionKey, type Sessions, sqlOptions, streamSSE } from '@unobase/core/internal';

import { isValidChannel, MAX_CHANNELS, mayUse, storedChannel } from './channels.ts';
import { MAX_BEHIND, type RealtimeEvent, type RealtimeHub, type Subscriber } from './hub.ts';
import { formatPosition, parsePosition, type Position } from './position.ts';

const HEARTBEAT_MS = 25_000;
const CHECK_MS = 30_000;

export interface RealtimeTiming {
  heartbeatMs?: number;
  checkMs?: number;
}

/**
 * `GET /api/realtime/events`: stored events over Server-Sent Events, docs/features/realtime.md.
 * Login required; `?channels=user,project:42` (default `user`); `Last-Event-ID` resumes.
 */
export function realtimeRoutes(
  app: Router,
  deps: { db: Db; sessions: Sessions; hub: RealtimeHub; config: UnobaseConfig },
  timing: RealtimeTiming = {},
): void {
  const { db, sessions, hub, config } = deps;
  const heartbeatMs = timing.heartbeatMs ?? HEARTBEAT_MS;
  const checkMs = timing.checkMs ?? CHECK_MS;

  app.get('/api/realtime/events', async (c) => {
    const user = requireUser(c);
    if (!hub.enabled) {
      throw ApiError.notFound('Realtime is not set up: the database has no ub.events table');
    }
    // Checked again while the stream is open: a session, not an API key.
    const token = readToken(c, config.auth.cookieName);
    if (!token) throw ApiError.unauthorized();
    // Client names (as sent back in each event) → stored names.
    const names = parseChannels(c.req.query('channels'));
    const stored = new Map<string, string>(names.map((name) => [storedChannel(name, user.id), name]));
    if (!(await authorized(db, user.id, names, sqlOptions(c)))) {
      throw new ApiError(403, 'channel_forbidden', 'Not allowed to subscribe to one of these channels');
    }

    // Resume: a valid, recent position replays what was missed; anything else starts from now with `resync`. So does one
    // ahead of the database: it comes from another (moved to another server, or restored), whose events it counts.
    const lastEventId = c.req.header('Last-Event-ID');
    const parsed = parsePosition(lastEventId);
    const recent = parsed && parsed.sentAt * 1000 >= Date.now() - config.realtime.retentionHours * 3_600_000;
    const from: Position | null = recent && parsed.position.tx <= (await hub.xmin()) ? parsed.position : null;
    const resync = lastEventId !== undefined && lastEventId !== '' && from === null;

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
        // Something it hasn't read: it may not be reading at all, and would never see the end.
        if (pending > 0) stream.abort();
        else void stream.close();
        finish();
      };
      const subscriber: Subscriber = {
        channels: new Set(stored.keys()),
        tokenHash: sessionKey(token),
        recheck: () => checkNow(),
        deliver: (event: RealtimeEvent) => {
          if (pending >= MAX_BEHIND) {
            close();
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
        drained: async () => void (await writing),
        close,
      };

      stream.onAbort(close);
      const heartbeat = setInterval(() => write(() => stream.write(': ping\n\n')), heartbeatMs);
      // Still logged in, and still allowed on every channel? Otherwise close: the reconnect gets 401 or 403. In external
      // mode, the access token expires: the client reconnects with its new one (docs/auth/external-auth.md).
      const checkNow = () => {
        void (async () => {
          const current = await sessions.session(token);
          if (
            !current ||
            current.twoFactorMissing ||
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

/** The requested channels, without duplicates; 400 `invalid_channel` if malformed or too many. */
function parseChannels(raw: string | undefined): string[] {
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
