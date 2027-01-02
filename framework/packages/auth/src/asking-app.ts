/**
 * The app a user asks from (docs/features/email.md, "A different email for each app"): it says its name in a header, which a
 * provider's login keeps until it comes back, or an email's link has it. What they ask for goes back to it.
 */
import { tryGetCurrentAuthEndpointContext } from '@better-auth/core/context';
import type { UnobaseConfig } from '@unobase/core';
import { type Frontend, frontendNamed } from '@unobase/core/internal';
import { addOAuthServerContext, getOAuthState } from 'better-auth/api';

/** The request header with its name: `createClient({ app })` sends it to the auth endpoints. */
export const APP_HEADER = 'Unobase-App';
/** The same in the link of an email, which the browser opens without that header, and in a provider's login. */
const APP_PARAMETER = 'app';

/** A provider's login starts: it comes back without the header. Better Auth keeps the name, which the browser can't change. */
export async function keepApp(app: Frontend): Promise<void> {
  if (app.name) await addOAuthServerContext({ [APP_PARAMETER]: app.name });
}

/**
 * Who asks: a request with the header, checked when it came in, a provider's login they started ({@link keepApp}), or the
 * link of an email that they opened.
 */
export async function askingApp(
  config: UnobaseConfig,
  request?: { headers?: Headers | undefined; url?: string | undefined } | null,
): Promise<Frontend> {
  const kept = (await getOAuthState())?.serverContext?.[APP_PARAMETER];
  // Direct betterAuth.api calls can supply headers without a Request. The endpoint keeps them through the email callbacks.
  const headers = tryGetCurrentAuthEndpointContext()?.headers ?? request?.headers;
  const name =
    headers?.get(APP_HEADER) ??
    (typeof kept === 'string' ? kept : null) ??
    (request?.url ? new URL(request.url, config.backendUrl).searchParams.get(APP_PARAMETER) : null);
  return frontendNamed(config, name) ?? frontendNamed(config)!;
}

/** A page of the app from its path (`/projects`); an address in full stays, for Better Auth to check. */
export const pageOf = (app: Frontend, page: string): string => (/^\/(?![/\\])/.test(page) ? app.url + page : page);

/**
 * A link to the backend, for the app that asked: the page it goes to afterwards is the app's (a login that names none has
 * Better Auth's, `/`), and it has the app's name when it isn't the main one.
 */
export function linkFor(config: UnobaseConfig, app: Frontend, link: string): string {
  const url = new URL(link);
  const page = url.searchParams.get('callbackURL');
  if (page) url.searchParams.set('callbackURL', pageOf(app, page));
  if (app.name !== config.mainFrontend) url.searchParams.set(APP_PARAMETER, app.name!);
  return url.href;
}
