import { useSession } from '@better-auth-ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from '@tanstack/react-router';

import { authClient, unobase } from './clients';

/** The user's notes: SQL functions of unobase/db, run as the user Better Auth logged in. */
export function MyNotes() {
  const { data, isPending } = useSession(authClient);
  if (isPending) return <p>Loading…</p>;
  if (!data) {
    return (
      <main>
        <p>
          <Link to="/auth/$path" params={{ path: 'sign-in' }} className="underline">
            Log in
          </Link>{' '}
          to see your notes.
        </p>
      </main>
    );
  }
  return (
    <main className="flex flex-col gap-4">
      <p data-testid="current-user">{data.user.email}</p>
      <Notes
        of={data.user.id}
        list={() => unobase.rpc('my_notes', {})}
        add={(note) => unobase.rpc('add_note', { note })}
      />
    </main>
  );
}

/** This app's tab in Better Auth UI's organization page (main.tsx). The database checks who is a member. */
export function OrganizationNotes({ organizationId: organization_id }: { organizationId: string }) {
  return (
    <Notes
      of={organization_id}
      list={() => unobase.rpc('organization_notes', { organization_id })}
      add={(note) => unobase.rpc('add_organization_note', { organization_id, note })}
    />
  );
}

interface NotesProps {
  /** Whose: the id of a user or of an organization. */
  of: string;
  list: () => Promise<{ id: string; note: string }[]>;
  add: (note: string) => Promise<unknown>;
}

function Notes({ of, list, add }: NotesProps) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const queryKey = ['notes', of];
  // Without an id, the organization is still loading.
  const notes = useQuery({ queryKey, queryFn: list, enabled: of !== '' });
  const added = useMutation({
    mutationFn: add,
    onSuccess: async (_, saved) => {
      setNote((draft) => (draft === saved ? '' : draft));
      // The first list, when it is still on its way, was read before this note: without this, it isn't read again.
      await queryClient.cancelQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    added.mutate(note);
  };
  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex gap-2">
        <input
          aria-label="New note"
          className="grow rounded border px-3 py-2"
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <button type="submit" className="rounded border px-3 py-2">
          Add
        </button>
      </form>
      {added.error && <p role="alert">{added.error.message}</p>}
      <ul data-testid="notes" className="list-disc pl-6">
        {notes.data?.map(({ id, note }) => (
          <li key={id}>{note}</li>
        ))}
      </ul>
    </div>
  );
}
