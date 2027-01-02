import { passkeyClient } from '@better-auth/passkey/client';
import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import { adminClient, twoFactorClient } from 'better-auth/client/plugins';

import type { Database } from '../types';
import { external } from './environments';

/** This app's name, and where the backend is (unobase frontend-config writes it). */
const config = await loadConfig();

let refused = () => {};
/** Called when a call is refused for its session (401), whichever client made it. */
export function onRefused(handler: () => void): void {
  refused = handler;
}

/** For both clients. A backend that can't be reached is an answer too, which each page shows as a refusal. */
const reach: typeof fetch = async (input, init) => {
  try {
    const answer = await fetch(input, init);
    if (answer.status === 401) refused();
    return answer;
  } catch (e) {
    if (init?.signal?.aborted) throw e;
    const message = 'No connection to the server. Try again.';
    return Response.json({ error: 'unreachable', message }, { status: 503 });
  }
};

/**
 * The admin's endpoints, and the project's SQL functions, as the logged-in user. `unobase.external`: the login on the
 * company's login server, null when the project has the accounts.
 */
export const unobase = createClient<Database>({ ...config, fetch: reach, ...(external && { auth: 'external' as const }) });

/** Accounts and logins: Better Auth's own client, on the same session. In external mode, `getSession()` alone. */
export const authClient = createAuthClient({
  ...unobase.authOptions,
  plugins: [adminClient(), twoFactorClient(), passkeyClient()],
});

/** Better Auth's client answers `{ data, error }`: its error's text, or empty. */
export function refusal({ error }: { error: { message?: string; statusText: string } | null }): string {
  return error ? (error.message ?? error.statusText) : '';
}

/** What it answered; its error is thrown, as `unobase` does. */
export function answered<T>(answer: Parameters<typeof refusal>[0] & { data: T }): NonNullable<T> {
  if (answer.error) throw new Error(refusal(answer));
  return answer.data!;
}
