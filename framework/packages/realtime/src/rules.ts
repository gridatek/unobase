import { setTimeout as wait } from 'node:timers/promises';

import { ConfigError, type FeatureContext } from '@unobase/core';
import { ApiError, checkOptions, type RequestState, runAsCaller } from '@unobase/core/internal';

import { hasChannel, isValidListedChannel } from './channels.ts';

/** A channel of the project, or a kind of channels, with its rules (docs/features/realtime.md). `ub` answers for the user. */
export interface RealtimeChannel {
  /** Its name: `agents`, or `room:*`, where `*` is any one part of the name. */
  name: string;
  /** Anyone may listen, visitors too. To send, or to be shown, someone needs `authorize`. */
  public?: boolean;
  /** Who may join, and send: only `true` lets in. */
  authorize?: (channel: string, ub: FeatureContext) => Promise<boolean> | boolean;
  /**
   * Gets what an app sends, which nothing has checked: the others get only what it sends them, with `ub.broadcast()`.
   * Its errors are a route's, for the app that sent the message. Without it, an app's message goes to the others as it is.
   */
  onMessage?: (channel: string, event: string, payload: unknown, ub: FeatureContext) => Promise<void> | void;
  /** What a member shows the others, from the state their app sent, which nothing has checked; null refuses it. */
  presenceState?: (channel: string, state: unknown, ub: FeatureContext) => unknown;
}

const OPTIONS = { name: true, public: true, authorize: true, onMessage: true, presenceState: true } as const;
const RULES = ['authorize', 'onMessage', 'presenceState'] as const;

/** Refuses a list where a channel would stay closed, or open, without a word. */
export function checkChannels(channels: readonly RealtimeChannel[]): void {
  if (!Array.isArray(channels) || !channels.every((channel) => typeof channel === 'object' && channel !== null)) {
    throw new ConfigError(["realtime: a list of channels, such as [{ name: 'room:*', authorize: … }]"]);
  }
  const problems = channels.flatMap((channel: RealtimeChannel, i) => {
    const { name } = channel;
    if (!isValidListedChannel(name)) {
      return [`realtime: "${name}" can't be a channel's name: use * for a whole part that varies ("room:*"), not the first; at most 200 characters; "user" is each user's own`];
    }
    checkOptions(`realtime "${name}"`, channel, OPTIONS);
    // Node runs TypeScript without checking its types: `onMessage: false` would let the messages through unchecked.
    const wrong = RULES.filter((rule) => channel[rule] !== undefined && typeof channel[rule] !== 'function');
    if (wrong.length > 0) return wrong.map((rule) => `realtime "${name}": ${rule} must be a function`);
    if (channel.public !== undefined && typeof channel.public !== 'boolean') return [`realtime "${name}": public must be true or false`];
    if (!channel.public && !channel.authorize) return [`realtime "${name}": nobody could join it: give it authorize, or public: true`];
    const before = channels.slice(0, i).find((other) => isValidListedChannel(other.name) && hasChannel(other.name, name));
    return before ? [`realtime "${name}": never used, "${before.name}" comes before and has its names`] : [];
  });
  if (problems.length > 0) throw new ConfigError(problems);
}

/**
 * Asks the rules of the project's channels, as the user: at each join and `track`, and again for every open channel
 * (`checkMs`). A rule that fails throws: a bug, not a refusal.
 */
export class ChannelRules {
  readonly #backend: FeatureContext;
  readonly #channels: readonly RealtimeChannel[];

  constructor(backend: FeatureContext, channels: readonly RealtimeChannel[]) {
    this.#backend = backend;
    this.#channels = channels;
  }

  /** Visitors have something to listen to. */
  get forVisitors(): boolean {
    return this.#channels.some((channel) => channel.public);
  }

  /** Anyone may listen to it. */
  isPublic(name: string): boolean {
    return this.#find(name)?.public === true;
  }

  /** Whether the user may use a channel: `user` always, one that isn't listed never (`user:<id>` is only `user`). */
  async mayUse(caller: RequestState, name: string): Promise<boolean> {
    if (name === 'user') return true;
    const authorize = this.#find(name)?.authorize;
    if (!authorize) return false;
    return (await this.#ask('authorize', caller, (ub) => authorize(name, ub))) === true;
  }

  /** The presence state to store for a member; null: refused. Without a rule, the state as sent. */
  async presenceState(caller: RequestState, name: string, sent: unknown): Promise<{ state: unknown } | null> {
    const presenceState = this.#find(name)?.presenceState;
    if (!presenceState) return { state: sent };
    const state = await this.#ask('presenceState', caller, (ub) => presenceState(name, sent, ub));
    return state === null || state === undefined ? null : { state };
  }

  /** Gives an app's message to the project. False: it doesn't take it, and the message goes to the channel. */
  async onMessage(caller: RequestState, name: string, event: string, payload: unknown): Promise<boolean> {
    const onMessage = this.#find(name)?.onMessage;
    if (!onMessage) return false;
    await this.#run('onMessage', caller, (ub) => onMessage(name, event, payload, ub));
    return true;
  }

  /** The first that has this name, as with routes. */
  #find(name: string): RealtimeChannel | undefined {
    return this.#channels.find((channel) => hasChannel(channel.name, name));
  }

  /** The rule's answer; undefined when it refuses by an error. */
  async #ask<T>(rule: keyof RealtimeChannel, caller: RequestState, work: (ub: FeatureContext) => T | Promise<T>): Promise<T | undefined> {
    try {
      return await this.#run(rule, caller, work);
    } catch (e) {
      if (isRefusal(e)) return undefined;
      throw e;
    }
  }

  async #run<T>(what: keyof RealtimeChannel, caller: RequestState, work: (ub: FeatureContext) => T | Promise<T>): Promise<T> {
    const { db, config } = this.#backend;
    const name = `realtime ${what}`;
    const seconds = config.functionTimeoutSeconds;
    const answered = new AbortController();
    try {
      return await Promise.race([
        runAsCaller(db, caller, { timeoutSeconds: seconds, name }, async () => work(this.#backend)),
        // One that never ends would stop the connection's next messages, and the checks of every other one.
        wait(seconds * 1000, undefined, { signal: answered.signal }).then(() => {
          throw new Error(`${name} didn't answer in ${seconds} s (backend.function-timeout-seconds)`);
        }),
      ]);
    } finally {
      answered.abort();
    }
  }
}

/** `ub.hasRoleOrThrow()`, and in SQL `ub.has_role_or_throw()` or a RAISE like it: not a table the rule may not read. */
function isRefusal(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 403;
  const { code, routine } = (e ?? {}) as { code?: unknown; routine?: unknown };
  return code === '42501' && routine === 'exec_stmt_raise';
}
