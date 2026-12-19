import { ConfigError } from './config.ts';

/**
 * Refuses the options a call doesn't know. Node runs TypeScript without checking its types: a misspelled option would be
 * ignored, and a backend without its features starts open to everyone.
 *
 * @param call the function, for the message
 * @param known every option of the type: the compiler refuses a missing one
 */
export function checkOptions<T extends object>(call: string, options: T, known: Record<keyof T, true>): void {
  const problems = Object.keys(options)
    .filter((name) => !Object.hasOwn(known, name))
    .map((name) => `${call}: unknown option "${name}" (its options: ${Object.keys(known).join(', ')})`);
  if (problems.length > 0) throw new ConfigError(problems);
}
