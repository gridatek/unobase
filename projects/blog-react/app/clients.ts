/** The browser's: loaded by what a visitor does (log in, write, log out), not to read. */
import { createClient } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';

/** The API, as whoever is logged in: the browser sends the session's cookie. */
export const client = createClient();

/** Better Auth's own client, on the same session. */
export const authClient = createAuthClient(client.authOptions);

/** Better Auth's client answers `{ data, error }`: throws its error, as `client` does. */
export async function answered(answer: Promise<{ error: { message?: string } | null }>): Promise<void> {
  const { error } = await answer;
  if (error) throw new Error(error.message);
}
