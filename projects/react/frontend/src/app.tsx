import { Auth, Settings, UserButton } from '@better-auth-ui/heroui';
import { Admin } from '@better-auth-ui/heroui/plugins/admin';
import { useSession } from '@better-auth-ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, Navigate, Route, Routes, useParams } from 'react-router';

import { authClient, unobase } from './clients';

export function App() {
  const { data } = useSession(authClient);
  // To show the link only: the backend checks each call.
  const isAdmin = data?.user.role?.split(',').includes('admin');
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex items-center gap-6">
        <Link to="/" className="mr-auto text-xl font-semibold">
          Unobase with React
        </Link>
        {isAdmin && <Link to="/admin/users">Users</Link>}
        <UserButton />
      </header>
      <Routes>
        <Route path="/" element={<Notes />} />
        <Route path="/auth/:path" element={<AuthPage />} />
        <Route path="/settings/:path" element={<SettingsPage />} />
        <Route path="/admin/:path" element={<AdminPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}

/** Better Auth UI's pages: sign-in, sign-up, forgot-password, reset-password, two-factor… */
function AuthPage() {
  const { path } = useParams();
  return (
    <main className="flex justify-center">
      <Auth path={path!} />
    </main>
  );
}

/** Better Auth UI's settings: account and security. */
function SettingsPage() {
  const { path } = useParams();
  return (
    <main>
      <Settings path={path!} />
    </main>
  );
}

/** Better Auth UI's admin page: the users, for one with the admin role. */
function AdminPage() {
  const { path } = useParams();
  return (
    <main>
      <Admin path={path!} />
    </main>
  );
}

/** The user's notes: SQL functions of unobase/db, run as the user Better Auth logged in. */
function Notes() {
  const session = useSession(authClient);
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const userId = session.data?.user.id;
  const notes = useQuery({
    queryKey: ['notes', userId],
    queryFn: () => unobase.rpc('my_notes', {}),
    enabled: userId !== undefined,
  });
  const add = useMutation({
    mutationFn: (text: string) => unobase.rpc('add_note', { note: text }),
    onSuccess: async () => {
      setNote('');
      await queryClient.invalidateQueries({ queryKey: ['notes'] });
    },
  });

  if (session.isPending) return <p>Loading…</p>;
  if (!session.data) {
    return (
      <main>
        <p>
          <Link to="/auth/sign-in" className="underline">
            Log in
          </Link>{' '}
          to see your notes.
        </p>
      </main>
    );
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate(note);
  };
  return (
    <main className="flex flex-col gap-4">
      <p data-testid="current-user">{session.data.user.email}</p>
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
      {add.error && <p role="alert">{add.error.message}</p>}
      <ul data-testid="notes" className="list-disc pl-6">
        {notes.data?.map(({ id, note }) => (
          <li key={id}>{note}</li>
        ))}
      </ul>
    </main>
  );
}
