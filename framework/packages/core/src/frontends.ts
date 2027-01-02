/**
 * The project's frontends, as its backend knows them: each by its name in unobase.yaml, one of them the main one (`main:
 * true`). What concerns one app only (its pages, its emails) asks here which it is: a name is given, never guessed.
 */
import type { UnobaseConfig } from './config.ts';

export interface Frontend {
  /** Null: one server for the pages and the API, there is no other. */
  name: string | null;
  /** Its pages' address. */
  url: string;
}

/** The one of this name; without a name, the main one. Undefined: there is none of this name. */
export function frontendNamed(config: Pick<UnobaseConfig, 'frontends' | 'mainFrontend' | 'appUrl'>, name?: string | null): Frontend | undefined {
  const { frontends, mainFrontend, appUrl } = config;
  if (mainFrontend === null || !name) return { name: mainFrontend, url: appUrl };
  return Object.hasOwn(frontends, name) ? { name, url: frontends[name]! } : undefined;
}
