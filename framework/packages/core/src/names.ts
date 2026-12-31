import type { Env } from './settings.ts';

/** The builder's names under a section of the settings (`apps`, `email.templates`): those with a value, in the files' order. */
export function namesUnder(settings: Env, section: string): string[] {
  const names = Object.keys(settings)
    .filter((key) => settings[key] && key.startsWith(`${section}.`))
    .map((key) => key.slice(section.length + 1).split('.')[0]!);
  return [...new Set(names)];
}
