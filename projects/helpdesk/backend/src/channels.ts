import type { RealtimeChannel } from '@unobase/realtime';

/** A ticket's channel, and its id. */
const TICKET = /^ticket:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The helpdesk's channels (docs/features/realtime.md). */
export const channels: RealtimeChannel[] = [
  // A ticket opened or updated.
  { name: 'agents', authorize: (_channel, ub) => ub.hasRole('agent') },
  // A ticket: its new messages, who is there and who is typing. For its customer and the agents.
  {
    name: 'ticket:*',
    authorize: async (channel, ub) => {
      const id = TICKET.exec(channel)?.[1];
      if (!id) return false;
      const found = await ub.db.transaction((sql) => sql`
        SELECT 1 FROM public.tickets WHERE id = ${id} AND (user_id = ub.user_id() OR ub.has_role('agent'))`);
      return found.length > 0;
    },
    // "An agent is here" is the role, not the app's word.
    presenceState: (_channel, state, ub) => ({ ...(state as object), agent: ub.hasRole('agent') }),
  },
];
