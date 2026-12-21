import type { Feature } from '@unobase/core';

import { RealtimeHub } from './hub.ts';
import { LiveHub } from './live.ts';
import { realtimeRoutes } from './routes.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** Realtime events of this instance (the realtime feature). */
    realtime?: RealtimeHub;
    /** Live channels over WebSocket of this instance (the realtime feature). */
    live?: LiveHub;
  }
}

/** The realtime feature (docs/features/realtime.md): events over SSE, and live channels over WebSocket. */
export function realtime(): Feature {
  return {
    name: 'realtime',
    setup(backend) {
      const { config, db, sessionEvents } = backend;
      // The auth feature may set the sessions after this one: always the backend's current ones.
      const sessions = { session: (token: string | null) => backend.sessions.session(token) };
      const hub = new RealtimeHub(db, { retentionHours: config.realtime.retentionHours });
      const live = new LiveHub(db, sessions, config.auth.cookieName);
      live.allowOrigins(config.cors.origins);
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
      realtimeRoutes(backend.app, { db: backend.db, sessions, hub: backend.realtime!, config: backend.config });
    },
    async start({ realtime }) {
      await realtime!.start();
    },
    async listening({ live }, server) {
      live!.attach(server);
      await live!.start();
    },
    async stop({ realtime, live }) {
      await realtime!.stop();
      await live!.stop();
    },
  };
}
