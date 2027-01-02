import { ClientOnly, createRootRoute, HeadContent, Navigate, Scripts } from '@tanstack/react-router';
import { lazy, type ReactNode } from 'react';

import styles from '../styles.css?url';

const Providers = lazy(() => import('../main'));

export const Route = createRootRoute({
  ssr: false,
  head: () => ({ links: [{ rel: 'stylesheet', href: styles }] }),
  // The auth clients read config.json in the browser, after the static shell loads.
  component: () => <ClientOnly><Providers /></ClientOnly>,
  notFoundComponent: () => <Navigate to="/" replace />,
  shellComponent: Document,
});

function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" href="/favicon.ico" />
        <title>Unobase with React</title>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
