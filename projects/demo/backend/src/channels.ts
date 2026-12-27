import type { RealtimeChannel } from '@unobase/realtime';

/** The demo's channels (docs/features/realtime.md). `user`, each user's own, needs no rule. */
export const channels: RealtimeChannel[] = [
  // A chat for every logged-in user.
  { name: 'room:lobby', authorize: () => true },
  // A project's, for its owner.
  {
    name: 'project:*',
    authorize: async (channel, ub) => {
      const found = await ub.db.transaction((sql) => sql`
        SELECT 1 FROM public.projects WHERE 'project:' || id = ${channel} AND owner_id = ub.user_id()`);
      return found.length > 0;
    },
  },
];
