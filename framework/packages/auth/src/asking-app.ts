/**
 * The app a user asks from (docs/features/email.md, "An email per app"): it says its name, and what they ask for goes back
 * to it, with its own emails. Without a name, the main one. Never guessed, from the page's origin for one.
 */
import type { UnobaseConfig } from '@unobase/core';

/** The request header with its name: `createClient({ app })` sends it to the auth endpoints. */
export const APP_HEADER = 'Unobase-App';
/** The same in the link of an email, which the browser opens without that header. */
const APP_PARAMETER = 'app';

export interface AskingApp {
  /** Null: one server for the pages and the API, there is no other. */
  name: string | null;
  /** Its pages' address. */
  url: string;
}

/** The frontend of this name, or the main one without a name. Undefined: there is none of this name. */
export function appNamed({ frontends, appUrl }: UnobaseConfig, name?: string | null): AskingApp | undefined {
  const [main] = Object.keys(frontends);
  if (main === undefined) return { name: null, url: appUrl };
  const asked = name || main;
  return Object.hasOwn(frontends, asked) ? { name: asked, url: frontends[asked]! } : undefined;
}

/** Who asks: a request with the header, checked when it came in, or the link of an email that they opened. */
export function askingApp(config: UnobaseConfig, request?: { headers?: Headers | undefined; url?: string | undefined } | null): AskingApp {
  const name = request?.headers?.get(APP_HEADER) ?? (request?.url ? new URL(request.url, config.backendUrl).searchParams.get(APP_PARAMETER) : null);
  return appNamed(config, name) ?? appNamed(config)!;
}

/** A link to the backend, with the app that asked for it when it isn't the main one. */
export function linkFor(config: UnobaseConfig, app: AskingApp, link: string): string {
  if (app.name === null || app.name === appNamed(config)!.name) return link;
  const url = new URL(link);
  url.searchParams.set(APP_PARAMETER, app.name);
  return url.href;
}
