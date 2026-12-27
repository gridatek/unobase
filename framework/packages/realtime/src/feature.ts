import type { Feature } from '@unobase/core';

import { Connections } from './connections.ts';
import { ChannelRules, checkChannels, type RealtimeChannel } from './rules.ts';
import { SavedMessages } from './saved.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** The apps' connections to this instance (the realtime feature). */
    realtime?: Connections;
  }
}

/** The notification of `ub.recheck_channel()`. */
const RECHECK_CHANNEL = 'unobase_realtime_recheck';

/**
 * The realtime feature (docs/features/realtime.md): the project's channels, over one WebSocket for each app. One that isn't
 * in the list is closed, but `user`, each user's own.
 */
export function realtime(channels: readonly RealtimeChannel[] = []): Feature {
  checkChannels(channels);
  let saved: SavedMessages;
  let unlisten: (() => Promise<void>) | undefined;
  return {
    name: 'realtime',
    setup(backend) {
      const { config, db, sessionEvents } = backend;
      // The auth feature may set the sessions after this one: always the backend's current ones.
      const sessions = { session: (token: string | null) => backend.sessions.session(token) };
      saved = new SavedMessages(db, { retentionHours: config.realtime.retentionHours });
      const connections = new Connections(db, sessions, config, new ChannelRules(backend, channels), saved);
      sessionEvents.onLogout((key) => connections.closeSession(key));
      sessionEvents.onEnded(() => void connections.recheckAll());
      backend.realtime = connections;
    },
    async start({ db, log, realtime }) {
      const open = channels.filter((channel) => channel.public === true).map((channel) => channel.name);
      if (open.length > 0) log(`channels without a login: [${open.join(', ')}]`);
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
