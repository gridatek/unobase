import type { Feature } from '@unobase/core';
import { checkOptions } from '@unobase/core/internal';

import { RealtimeHub } from './hub.ts';
import { LiveHub } from './live.ts';
import { realtimeRoutes } from './routes.ts';
import { ChannelRules, type RealtimeOptions } from './rules.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** Realtime events of this instance (the realtime feature). */
    realtime?: RealtimeHub;
    /** Live channels over WebSocket of this instance (the realtime feature). */
    live?: LiveHub;
  }
}

/** The notification of `ub.recheck_channel()`. */
const RECHECK_CHANNEL = 'unobase_realtime_recheck';

/**
 * The realtime feature (docs/features/realtime.md): events over SSE, and live channels over WebSocket, with the
 * project's rules for its channels.
 */
export function realtime(options: RealtimeOptions = {}): Feature {
  checkOptions('realtime', options, { authorize: true, presenceState: true, onMessage: true });
  let rules: ChannelRules;
  let unlisten: (() => Promise<void>) | undefined;
  return {
    name: 'realtime',
    setup(backend) {
      const { config, db, sessionEvents } = backend;
      // The auth feature may set the sessions after this one: always the backend's current ones.
      const sessions = { session: (token: string | null) => backend.sessions.session(token) };
      const hub = new RealtimeHub(db, { retentionHours: config.realtime.retentionHours });
      rules = new ChannelRules(backend, options);
      const live = new LiveHub(db, sessions, config, rules);
      sessionEvents.onLogout((key) => {
        hub.closeSession(key);
        live.closeSession(key);
      });
      sessionEvents.onEnded(() => {
        hub.recheckAll();
        void live.recheckAll();
      });
      backend.realtime = hub;
      backend.live = live;
    },
    routes(backend) {
      const sessions = { session: (token: string | null) => backend.sessions.session(token) };
      realtimeRoutes(backend.app, { sessions, hub: backend.realtime!, config: backend.config, rules });
    },
    async start({ db, realtime, live }) {
      await realtime!.start();
      const listener = await db.sql.listen(RECHECK_CHANNEL, (text) => {
        const { channel, user } = JSON.parse(text) as { channel: string; user: string | null };
        realtime!.recheckChannel(channel, user);
        void live!.recheckChannel(channel, user);
      });
      unlisten = () => listener.unlisten();
    },
    async listening({ live }, server) {
      live!.attach(server);
      await live!.start();
    },
    async stop({ realtime, live }) {
      await unlisten?.().catch(() => undefined);
      await realtime!.stop();
      await live!.stop();
    },
  };
}
