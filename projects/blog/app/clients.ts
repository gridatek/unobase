/** The browser's: loaded by what a visitor does (log in, write, log out), not to read. */
import { createClient } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import { adminClient } from 'better-auth/client/plugins';
import { defaultRoles } from 'better-auth/plugins/admin/access';

/** The API, as whoever is logged in: the browser sends the session's cookie. */
export const client = createClient();

/** Better Auth's own client, on the same session. For Better Auth, an author is a user like any other: the role is the blog's. */
export const authClient = createAuthClient({
  ...client.authOptions,
  plugins: [adminClient({ roles: { ...defaultRoles, author: defaultRoles.user } })],
});

/** Better Auth's client answers `{ data, error }`: throws its error, as `client` does. */
export async function answered(answer: Promise<{ error: { message?: string } | null }>): Promise<void> {
  const { error } = await answer;
  if (error) throw new Error(error.message);
}

/** An admin makes someone's account, without a password: they choose it with the link of an email, and nobody else knows it. */
export async function addToTeam({ name, email, role }: { name: string; email: string; role: 'author' | 'admin' }): Promise<void> {
  await answered(authClient.admin.createUser({ name, email, role: ['user', role] })); // `user`, as everyone who signs up
  try {
    await answered(authClient.requestPasswordReset({ email, redirectTo: '/reset-password' }));
  } catch {
    throw new Error(`${name} has an account, but the email could not be sent. They can ask for it with “Forgot your password?”.`);
  }
}
