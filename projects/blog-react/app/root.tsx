import './styles.css';

import { type ReactNode, useState } from 'react';
import { isRouteErrorResponse, Link, Links, Meta, Outlet, Scripts, ScrollRestoration } from 'react-router';

import type { Route } from './+types/root';
import { callApi } from './call-api.server';
import { useReady } from './use-ready';
import { useUser } from './use-user';

export const loader = ({ request }: Route.LoaderArgs) =>
  callApi<{ user: { id: string; name: string; roles: string[] } } | null>(request, '/api/auth/get-session');

export function Layout({ children }: { children: ReactNode }) {
  const user = useUser();
  const ready = useReady();
  const [logoutFailed, setLogoutFailed] = useState(false);
  async function logOut() {
    setLogoutFailed(false);
    try {
      const { authClient, answered } = await import('./clients');
      await answered(authClient.signOut());
      location.assign('/'); // a new page, which the server renders for a visitor
    } catch {
      setLogoutFailed(true);
    }
  }

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" type="image/x-icon" href="/favicon.ico" />
        <Meta />
        <Links />
      </head>
      <body>
        <header>
          <Link to="/">The blog</Link>
          {user?.roles.includes('author') && <Link to="/write">Write</Link>}
          {user?.roles.includes('admin') && <Link to="/team">Team</Link>}
          {user ? (
            <>
              <span>Hello {user.name}</span>
              <button type="button" disabled={!ready} onClick={logOut}>
                Log out
              </button>
              {logoutFailed && <span role="alert">Could not log out. Try again.</span>}
            </>
          ) : (
            <Link to="/login">Log in</Link>
          )}
        </header>
        <main>{children}</main>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function Root() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return (
    <>
      <title>The blog</title>
      <p role="alert">{isRouteErrorResponse(error) && error.status === 404 ? 'There is no such page.' : 'The page can’t be read. Try again later.'}</p>
    </>
  );
}
