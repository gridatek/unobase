import type { RealtimeChannel } from '@unobase/realtime';

/** A project's channel, and its id. */
const PROJECT = /^project:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The demo's channels (docs/features/realtime.md). `user`, each user's own, needs no rule. */
export const channels: RealtimeChannel[] = [
  // A chat for every logged-in user, who is shown by their email: the account's, whatever the app says.
  {
    name: 'room:lobby',
    authorize: () => true,
    presenceState: (_channel, _state, ub) => ({ name: ub.getCurrentUserOrThrow().email }),
  },
  // A project's, for its owner.
  {
    name: 'project:*',
    authorize: async (channel, ub) => {
      const id = PROJECT.exec(channel)?.[1];
      if (!id) return false;
      const found = await ub.db.transaction((sql) => sql`
        SELECT 1 FROM public.projects WHERE id = ${id} AND owner_id = ub.user_id()`);
      return found.length > 0;
    },
  },
];
