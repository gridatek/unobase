import { ConfigError } from '@unobase/core';

/** Same rule as `ub.publish()` (R__…_realtime_publish.sql). */
const CHANNEL = /^[A-Za-z0-9_-]+(:[A-Za-z0-9_.-]+)*$/;
/** A public channel: a name, where `*` is any one part but the first. */
const PUBLIC_CHANNEL = /^(?!user(:|$))[A-Za-z0-9_-]+(:([A-Za-z0-9_.-]+|\*))*$/;
/** Same rule as event names in `ub.publish()`. */
const EVENT = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
/** Channels per connection. */
export const MAX_CHANNELS = 20;
/** Largest payload, in bytes of JSON (the same as `ub.publish()`). */
export const MAX_PAYLOAD_BYTES = 4096;

export function isValidChannel(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 200 && CHANNEL.test(name);
}

export function isValidEvent(name: unknown): name is string {
  return typeof name === 'string' && EVENT.test(name);
}

/** Refuses what can't be a public channel, before anything starts: whatever is unclear stays closed. */
export function checkPublicChannels(list: unknown): void {
  if (list === undefined) return;
  if (!Array.isArray(list) || !list.every((name) => typeof name === 'string')) {
    throw new ConfigError(["publicChannels: a list of channels, such as ['scores', 'game:*']"]);
  }
  const problems = (list as string[])
    .filter((name) => !PUBLIC_CHANNEL.test(name))
    .map((name) => `publicChannels: "${name}": a channel's name, with * for a part that varies ("game:*"); not "user", which is each user's own`);
  if (problems.length > 0) throw new ConfigError(problems);
}

export function isPublicChannel(list: readonly string[], name: string): boolean {
  const parts = name.split(':');
  return list.some((listed) => {
    const expected = listed.split(':');
    return expected.length === parts.length && expected.every((part, i) => part === '*' || part === parts[i]);
  });
}

/** The stored name of a channel: `user` is the user's own, `user:<id>`. */
export function storedChannel(name: string, userId: string): string {
  return name === 'user' ? `user:${userId}` : name;
}
