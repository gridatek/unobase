/**
 * The app a user asks from (docs/features/email.md, "A different email for each app"): it says its name in a header, or an
 * email's link has it, and what they ask for goes back to it.
 */
import type { UnobaseConfig } from '@unobase/core';
import { type Frontend, frontendNamed } from '@unobase/core/internal';

/** The request header with its name: `createClient({ app })` sends it to the auth endpoints. */
export const APP_HEADER = 'Unobase-App';
/** The same in the link of an email, which the browser opens without that header. */
const APP_PARAMETER = 'app';

/** Who asks: a request with the header, checked when it came in, or the link of an email that they opened. */
export function askingApp(config: UnobaseConfig, request?: { headers?: Headers | undefined; url?: string | undefined } | null): Frontend {
  const name = request?.headers?.get(APP_HEADER) ?? (request?.url ? new URL(request.url, config.backendUrl).searchParams.get(APP_PARAMETER) : null);
  return frontendNamed(config, name) ?? frontendNamed(config)!;
}

/** A link to the backend, with the app that asked for it when it isn't the main one. */
export function linkFor(config: UnobaseConfig, app: Frontend, link: string): string {
  if (app.name === config.mainFrontend) return link;
  const url = new URL(link);
  url.searchParams.set(APP_PARAMETER, app.name!);
  return url.href;
}
