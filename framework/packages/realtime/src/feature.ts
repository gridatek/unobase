import type { Feature } from '@unobase/core';
import { checkOptions } from '@unobase/core/internal';

import { Rooms } from './rooms.ts';
import { ChannelRules, type RealtimeOptions } from './rules.ts';
import { SavedMessages } from './saved.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** The rooms of this instance (the realtime feature). */
    realtime?: Rooms;
  }
}

/** The notification of `ub.recheck_channel()`. */
const RECHECK_CHANNEL = 'unobase_realtime_recheck';

/**
 * The realtime feature (docs/features/realtime.md): rooms, over one WebSocket for each app, with the project's rules for
 * them.
 */
export function realtime(options: RealtimeOptions = {}): Feature {
  checkOptions('realtime', options, { authorize: true, presenceState: true, onMessage: true });
  let saved: SavedMessages;
  let unlisten: (() => Promise<void>) | undefined;
  return {
    name: 'realtime',
    setup(backend) {
      const { config, db, sessionEvents } = backend;
      // The auth feature may set the sessions after this one: always the backend's current ones.
      const sessions = { session: (token: string | null) => backend.sessions.session(token) };
      saved = new SavedMessages(db, { retentionHours: config.realtime.retentionHours });
      const rooms = new Rooms(db, sessions, config, new ChannelRules(backend, options), saved);
      sessionEvents.onLogout((key) => rooms.closeSession(key));
      sessionEvents.onEnded(() => void rooms.recheckAll());
      backend.realtime = rooms;
    },
    async start({ db, realtime }) {
      await saved.start();
      const listener = await db.sql.listen(RECHECK_CHANNEL, (text) => {
        const { channel, user } = JSON.parse(text) as { channel: string; user: string | null };
        void realtime!.recheckChannel(channel, user);
      });
      unlisten = () => listener.unlisten();
    },
    async listening({ realtime }, server) {
      realtime!.attach(server);
      await realtime!.start();
    },
    async stop({ realtime }) {
      await unlisten?.().catch(() => undefined);
      await realtime!.stop();
      await saved.stop();
    },
  };
}
