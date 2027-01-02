import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, HeadContent, Link, Outlet, Scripts } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';

import { session } from '../queries';
import styles from '../styles.css?url';
import { useReady } from '../use-ready';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({ links: [{ rel: 'stylesheet', href: styles }] }),
  loader: ({ context }) => context.queryClient.fetchQuery(session),
  staleTime: Infinity, // Login and logout both load a fresh document.
  shellComponent: Document,
  component: Layout,
  notFoundComponent: () => <p role="alert">There is no such page.</p>,
  errorComponent: () => <p role="alert">The page can’t be read. Try again later.</p>,
});

function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" type="image/x-icon" href="/favicon.ico" />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function Layout() {
  const user = Route.useLoaderData();
  const ready = useReady();
  const [logoutFailed, setLogoutFailed] = useState(false);
  async function logOut() {
    setLogoutFailed(false);
    try {
      const { authClient, answered } = await import('../clients');
      await answered(authClient.signOut());
      location.assign('/'); // a new page, which the server renders for a visitor
    } catch {
      setLogoutFailed(true);
    }
  }

  return (
    <>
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
      <main><Outlet /></main>
    </>
  );
}
