import './styles.css';

import { AuthProvider } from '@better-auth-ui/heroui';
import { adminPlugin } from '@better-auth-ui/heroui/plugins/admin';
import { organizationPlugin } from '@better-auth-ui/heroui/plugins/organization';
import { passkeyPlugin } from '@better-auth-ui/heroui/plugins/passkey';
import { twoFactorPlugin } from '@better-auth-ui/heroui/plugins/two-factor';
import { deleteUserPlugin } from '@better-auth-ui/heroui/plugins/delete-user';
import { usernamePlugin } from '@better-auth-ui/heroui/plugins/username';
import { Toast } from '@heroui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useMatch, useNavigate } from 'react-router';

import { App } from './app';
import { authClient } from './clients';
import { OrganizationNotes } from './notes';

/** As Better Auth UI's own: else each part of a page reads the session again, which resets a form being filled. */
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 5000 } } });

/** Better Auth UI, with this app's router: its screens are at /auth/*, /settings/*, /organization/* and /admin/* (app.tsx). */
function Root() {
  const navigate = useNavigate();
  // The organization is the one of the address; null: the user's own account.
  const slug = useMatch('/organization/:slug/*')?.params.slug ?? null;
  return (
    <AuthProvider
      authClient={authClient}
      queryClient={queryClient}
      baseURL={window.location.origin}
      redirectTo="/"
      navigate={({ to, replace }) => void navigate(to, { replace: replace ?? false })}
      plugins={[
        twoFactorPlugin({ allowPasswordless: true }),
        passkeyPlugin(),
        deleteUserPlugin(),
        adminPlugin({ impersonationRedirectTo: '/' }),
        organizationPlugin({ slug }),
        usernamePlugin(),
        // This app's own tab in the page of an organization.
        {
          id: 'notes',
          organizationTabs: [{ id: 'notes', path: 'notes', label: 'Notes', component: OrganizationNotes }],
        },
      ]}
    >
      <App />
      <Toast.Provider />
    </AuthProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  </QueryClientProvider>,
);
