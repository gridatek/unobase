import type { RealtimeChannel } from '@unobase/realtime';

/** The helpdesk's channels (docs/features/realtime.md). */
export const channels: RealtimeChannel[] = [
  // A ticket opened or updated.
  { name: 'agents', authorize: (_channel, ub) => ub.hasRole('agent') },
  // A ticket: its new messages, who is there and who is typing. For its customer and the agents.
  {
    name: 'ticket:*',
    authorize: async (channel, ub) => {
      if (ub.hasRole('agent')) return true;
      const found = await ub.db.transaction((sql) => sql`
        SELECT 1 FROM public.tickets WHERE 'ticket:' || id = ${channel} AND user_id = ub.user_id()`);
      return found.length > 0;
    },
    // "An agent is here" is the role, not the app's word.
    presenceState: (_channel, state, ub) => ({ ...(state as object), agent: ub.hasRole('agent') }),
  },
];
