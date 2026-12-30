import type { StoragePolicy } from '@unobase/storage';

/** The helpdesk's files (docs/features/storage.md, "Private files for others too"). */
export const buckets: StoragePolicy['buckets'] = {
  // A message's file. Private: for who sent it, and the ticket's customer and the agents, as its messages.
  attachments: {
    // Gone after an hour if no message has it: fn.reply claims it.
    temporary: true,
    maxFileSizeMb: 5,
    authorize: async (file, ub) => {
      const found = await ub.db.transaction((sql) => sql`
        SELECT 1 FROM public.messages m JOIN public.tickets t ON t.id = m.ticket_id
        WHERE m.file_id = ${file.id} AND (t.user_id = ub.user_id() OR ub.has_role('agent'))`);
      return found.length > 0;
    },
  },
};
