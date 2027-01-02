import { Auth, Settings, UserButton } from '@better-auth-ui/heroui';
import { Admin } from '@better-auth-ui/heroui/plugins/admin';
import { Organization, OrganizationSwitcher } from '@better-auth-ui/heroui/plugins/organization';
import { useSession } from '@better-auth-ui/react';
import { Link, Outlet, useNavigate } from '@tanstack/react-router';

import { authClient } from './clients';

export function App() {
  const { data } = useSession(authClient);
  const navigate = useNavigate();
  // To show the link only: the backend checks each call.
  const isAdmin = data?.user.role?.split(',').includes('admin');
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex items-center gap-6">
        <Link to="/" className="mr-auto text-xl font-semibold">
          Unobase with React
        </Link>
        {isAdmin && <Link to="/admin/$path" params={{ path: 'users' }}>Users</Link>}
        {data && (
          <OrganizationSwitcher
            setActive={(organization) =>
              void navigate(organization
                ? { to: '/organization/$slug/$path', params: { slug: organization.slug, path: 'notes' } }
                : { to: '/' })
            }
          />
        )}
        <UserButton />
      </header>
      <Outlet />
    </div>
  );
}

/** Better Auth UI's pages: sign-in, sign-up, forgot-password, reset-password, two-factor… */
export function AuthPage({ path }: { path: string }) {
  return (
    <main className="flex justify-center">
      <Auth path={path} />
    </main>
  );
}

/** Better Auth UI's settings: account, security, organizations. */
export function SettingsPage({ path }: { path: string }) {
  return (
    <main>
      <Settings path={path} />
    </main>
  );
}

/** Better Auth UI's page of an organization: its settings, its people, and this app's notes (main.tsx). */
export function OrganizationPage({ path }: { path: string }) {
  return (
    <main>
      <Organization path={path} />
    </main>
  );
}

/** Better Auth UI's admin page: the users, for one with the admin role. */
export function AdminPage({ path }: { path: string }) {
  return (
    <main>
      <Admin path={path} />
    </main>
  );
}
