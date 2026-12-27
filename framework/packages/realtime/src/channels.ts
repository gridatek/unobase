/** Same rule as `ub.publish()` (R__…_realtime_publish.sql). */
const CHANNEL = /^[A-Za-z0-9_-]+(:[A-Za-z0-9_.-]+)*$/;
/** A listed channel: a name, where `*` is any one part but the first. `user` is each user's own. */
const LISTED_CHANNEL = /^(?!user(:|$))[A-Za-z0-9_-]+(:([A-Za-z0-9_.-]+|\*))*$/;
/** Same rule as event names in `ub.publish()`. */
const EVENT = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
/** A channel's longest name (the same as `ub.publish()`). */
const MAX_NAME = 200;
/** Channels per connection. */
export const MAX_CHANNELS = 20;
/** Largest payload, in bytes of JSON (the same as `ub.publish()`). */
export const MAX_PAYLOAD_BYTES = 4096;

export function isValidChannel(name: unknown): name is string {
  return typeof name === 'string' && name.length <= MAX_NAME && CHANNEL.test(name);
}

export function isValidEvent(name: unknown): name is string {
  return typeof name === 'string' && EVENT.test(name);
}

export function isValidListedChannel(name: unknown): name is string {
  return typeof name === 'string' && name.length <= MAX_NAME && LISTED_CHANNEL.test(name);
}

/** Whether a listed channel, `game:*`, has this one: `game:42`. */
export function hasChannel(listed: string, name: string): boolean {
  const expected = listed.split(':');
  const parts = name.split(':');
  return expected.length === parts.length && expected.every((part, i) => part === '*' || part === parts[i]);
}

/** The stored name of a channel: `user` is the user's own, `user:<id>`. */
export function storedChannel(name: string, userId: string): string {
  return name === 'user' ? `user:${userId}` : name;
}
