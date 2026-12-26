import { setTimeout as wait } from 'node:timers/promises';

import type { FeatureContext, Sql, TransactionSql } from '@unobase/core';
import { ApiError, type RequestState, runAsCaller } from '@unobase/core/internal';

import { isPublicChannel } from './channels.ts';

/** The project's code for its channels (docs/features/realtime.md). `ub` answers for the user. */
export interface RealtimeOptions {
  /**
   * The channels anyone may listen to, visitors too: `['scores', 'game:*']`, where `*` is any one part of the name. To send
   * there, or to be shown, someone needs `authorize`, as in the other channels.
   */
  publicChannels?: readonly string[];
  /** Who may join a channel: only `true` lets in. In place of `ub.realtime_authorize(channel)`. */
  authorize?: (channel: string, ub: FeatureContext) => Promise<boolean> | boolean;
  /**
   * What a member of a channel shows the others, from the state their app sent, which nothing has checked; null
   * refuses it. In place of `ub.realtime_presence_state(channel, state)`.
   */
  presenceState?: (channel: string, state: unknown, ub: FeatureContext) => unknown;
  /**
   * Gets what an app sends to a channel, which nothing has checked: the others get only what it sends them, with
   * `ub.broadcast()`. Its errors are a route's, for the app that sent the message. Without it, an app's message goes to
   * the others as it is. Not for `user`, between a user's own devices.
   */
  onMessage?: (channel: string, event: string, payload: unknown, ub: FeatureContext) => Promise<void> | void;
}

/**
 * Asks the project's rules, in Node or else in SQL, as the user: at each join and `track`, and again for every open
 * channel (`checkMs`). A rule that fails throws: a bug, not a refusal.
 */
export class ChannelRules {
  readonly #backend: FeatureContext;
  readonly #options: RealtimeOptions;

  constructor(backend: FeatureContext, options: RealtimeOptions) {
    this.#backend = backend;
    this.#options = options;
  }

  /** Visitors have something to listen to. */
  get forVisitors(): boolean {
    return !!this.#options.publicChannels?.length;
  }

  /** Anyone may listen to it. */
  isPublic(name: string): boolean {
    return isPublicChannel(this.#options.publicChannels ?? [], name);
  }

  /** Whether the user may use a channel: `user` always, `user:<id>` never (only through `user`), others by the rule. */
  async mayUse(caller: RequestState, name: string): Promise<boolean> {
    if (name === 'user') return true;
    if (name.startsWith('user:')) return false;
    const authorize = this.#options.authorize ?? authorizeInSql;
    return (await this.#ask('authorize', caller, (ub) => authorize(name, ub))) === true;
  }

  /** The presence state to store for a member; null: refused. Without a rule, the state as sent. */
  async presenceState(caller: RequestState, name: string, sent: unknown): Promise<{ state: unknown } | null> {
    const { presenceState } = this.#options;
    const answer = await this.#ask('presenceState', caller, async (ub) =>
      presenceState ? checked(await presenceState(name, sent, ub)) : presenceStateInSql(name, sent, ub),
    );
    return answer ?? null;
  }

  /** Gives an app's message to the project. False: it doesn't take it, and the message goes to the channel. */
  async onMessage(caller: RequestState, name: string, event: string, payload: unknown): Promise<boolean> {
    const { onMessage } = this.#options;
    if (!onMessage || name === 'user') return false;
    await this.#run('onMessage', caller, (ub) => onMessage(name, event, payload, ub));
    return true;
  }

  /** The rule's answer; undefined when it refuses by an error. */
  async #ask<T>(rule: keyof RealtimeOptions, caller: RequestState, work: (ub: FeatureContext) => T | Promise<T>): Promise<T | undefined> {
    try {
      return await this.#run(rule, caller, work);
    } catch (e) {
      if (isRefusal(e)) return undefined;
      throw e;
    }
  }

  async #run<T>(what: keyof RealtimeOptions, caller: RequestState, work: (ub: FeatureContext) => T | Promise<T>): Promise<T> {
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

const checked = (state: unknown) => (state === null || state === undefined ? null : { state });

/** Without the SQL function: only `user`. */
async function authorizeInSql(channel: string, { db }: FeatureContext): Promise<boolean> {
  try {
    const [row] = await db.transaction((sql) => sql<{ ok: boolean | null }[]>`SELECT ub.realtime_authorize(${channel}) AS ok`);
    return row?.ok === true;
  } catch (e) {
    if ((e as { code?: string }).code === '42883' && !(await hasFunction(db.sql, 'realtime_authorize'))) return false;
    throw e;
  }
}

function presenceStateInSql(channel: string, sent: unknown, { db }: FeatureContext): Promise<{ state: unknown } | null> {
  return db.transaction(async (sql) => {
    if (!(await hasFunction(sql, 'realtime_presence_state'))) return { state: sent };
    const [row] = await sql<{ state: unknown }[]>`
      SELECT ub.realtime_presence_state(${channel}, CAST(${JSON.stringify(sent)} AS text)::jsonb) AS state`;
    return checked(row?.state);
  });
}

/** Whether the project wrote this function, whatever its arguments: one written with others must fail, not be skipped. */
async function hasFunction(sql: Sql | TransactionSql, name: string): Promise<boolean> {
  const [row] = await sql<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'ub' AND p.proname = ${name}) AS found`;
  return row!.found;
}
