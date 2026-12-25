import { Auth, Settings, UserButton } from '@better-auth-ui/heroui';
import { Admin } from '@better-auth-ui/heroui/plugins/admin';
import { Organization, OrganizationSwitcher } from '@better-auth-ui/heroui/plugins/organization';
import { useSession } from '@better-auth-ui/react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';

import { authClient } from './clients';
import { MyNotes } from './notes';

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
        {isAdmin && <Link to="/admin/users">Users</Link>}
        {data && (
          <OrganizationSwitcher
            setActive={(organization) =>
              void navigate(organization ? `/organization/${organization.slug}/notes` : '/')
            }
          />
        )}
        <UserButton />
      </header>
      <Routes>
        <Route path="/" element={<MyNotes />} />
        <Route path="/auth/:path" element={<AuthPage />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/login" element={<Login />} />
        <Route path="/settings/:path" element={<SettingsPage />} />
        <Route path="/organization/:slug/:path" element={<OrganizationPage />} />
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

/** Where the backend sends a reset link asked without a page of its own: Better Auth UI's, with the link's token. */
function ResetPassword() {
  const { search } = useLocation();
  return <Navigate to={`/auth/reset-password${search}`} replace />;
}

/** Where the backend sends a login that a provider, or itself, refused (`?error=`): Better Auth UI's page for it. */
function Login() {
  const { search } = useLocation();
  return <Navigate to={search.includes('error=') ? `/auth/error${search}` : '/auth/sign-in'} replace />;
}

/** Better Auth UI's settings: account, security, organizations. */
function SettingsPage() {
  const { path } = useParams();
  return (
    <main>
      <Settings path={path!} />
    </main>
  );
}

/** Better Auth UI's page of an organization: its settings, its people, and this app's notes (main.tsx). */
function OrganizationPage() {
  const { path } = useParams();
  return (
    <main>
      <Organization path={path!} />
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
