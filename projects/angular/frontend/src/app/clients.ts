import { passkeyClient } from '@better-auth/passkey/client';
import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import { adminClient, twoFactorClient } from 'better-auth/client/plugins';

import { type AngularFunctions, values } from '../types';

/** Where the backend is (unobase frontend-config writes it). */
const { backendUrl } = await loadConfig();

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

/** The SQL functions and files of the project, as the logged-in user; the admin's endpoints. */
export const unobase = createClient<AngularFunctions>({ backendUrl, values, fetch: reach });

/** Accounts and logins: Better Auth's own client, on the same session. */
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
