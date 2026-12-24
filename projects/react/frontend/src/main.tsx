import './styles.css';

import { AuthProvider } from '@better-auth-ui/heroui';
import { adminPlugin } from '@better-auth-ui/heroui/plugins/admin';
import { passkeyPlugin } from '@better-auth-ui/heroui/plugins/passkey';
import { twoFactorPlugin } from '@better-auth-ui/heroui/plugins/two-factor';
import { deleteUserPlugin } from '@better-auth-ui/heroui/plugins/delete-user';
import { Toast } from '@heroui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useNavigate } from 'react-router';

import { App } from './app';
import { authClient } from './clients';

const queryClient = new QueryClient();

/** Better Auth UI, with this app's router: its screens are at /auth/*, /settings/* and /admin/* (app.tsx). */
function Root() {
  const navigate = useNavigate();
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
