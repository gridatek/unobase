import { useState } from 'react';
import { redirect } from 'react-router';

import type { Route } from './+types/team-page';
import { callApi } from './call-api.server';
import { Form, type Written } from './form';
import { useUser } from './use-user';

/** A visitor logs in first. */
export async function loader({ request }: Route.LoaderArgs) {
  const { data: session } = await callApi<object | null>(request, '/api/auth/get-session');
  if (!session) throw redirect('/login');
  return null;
}

/** For admins, who make the accounts of those who write or run the blog; the API checks it too. */
export default function TeamPage() {
  const user = useUser();
  const [added, setAdded] = useState('');

  async function add({ name, email, role }: Written) {
    const { addToTeam } = await import('./clients');
    await addToTeam({ name, email, role: role as 'author' | 'admin' });
    setAdded(name);
  }

  return (
    <>
      <title>The team</title>
      <h1>The team</h1>
      {!user?.roles.includes('admin') ? (
        <p role="alert">Only admins add people here.</p>
      ) : added ? (
        <>
          <p role="status">{added} gets an email, with a link to choose a password.</p>
          <button type="button" onClick={() => setAdded('')}>
            Add someone else
          </button>
        </>
      ) : (
        <Form button="Add" send={add}>
          <label>
            Name <input name="name" required />
          </label>
          <label>
            Email <input name="email" type="email" required />
          </label>
          <label>
            Role
            <select name="role">
              <option value="author">Author</option>
              <option value="admin">Admin</option>
            </select>
          </label>
        </Form>
      )}
    </>
  );
}
