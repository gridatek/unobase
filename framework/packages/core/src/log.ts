import { subscribe, unsubscribe } from 'node:diagnostics_channel';

import type { UnobaseConfig } from './config.ts';
import { connectionProblem } from './connection.ts';
import { DOCS, OWN_AUTHORITY } from './docs.ts';

/**
 * What the backend's log says when something goes wrong (docs/deploy/README.md, "Under load"): what failed and why, in
 * a few lines. What lasts and concerns every call (no database, no connection free) once a minute, not once per call.
 */

const MINUTE = 60_000;
const said = new Map<string, { at: number; more: number }>();

/** A line at most once a minute for each `subject`, then with how many times more it happened. */
export function warnSeldom(subject: string, line: string): void {
  const last = said.get(subject);
  if (last && performance.now() - last.at < MINUTE) {
    last.more++;
    return;
  }
  if (said.size >= 500) said.clear();
  said.set(subject, { at: performance.now(), more: 0 });
  console.warn(`Unobase: ${line}${last?.more ? ` (and ${last.more} times more since this was last said)` : ''}`);
}

/** How many errors deep the log goes: each may have another as its cause. */
const CAUSES = 5;

/** An error for the log: its message, PostgreSQL's code and context, where in the code, and its causes. */
export function errorText(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) return String(error);
  const { code, where, detail, hint } = error as { code?: unknown; where?: unknown; detail?: unknown; hint?: unknown };
  const lines = [`${error.name}: ${error.message}${typeof code === 'string' && !error.message.includes(code) ? ` (${code})` : ''}`];
  for (const [name, text] of Object.entries({ where, detail, hint })) {
    if (typeof text === 'string') lines.push(`    ${name}: ${text.replaceAll('\n', '\n      ')}`);
  }
  const frames = (error.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line));
  lines.push(...frames.filter((frame) => !/node:internal|[\\/]node_modules[\\/]postgres[\\/]/.test(frame)));
  const causes = error instanceof AggregateError ? error.errors : error.cause === undefined ? [] : [error.cause];
  if (depth < CAUSES) for (const cause of causes) lines.push(`  Caused by: ${errorText(cause, depth + 1)}`);
  return lines.join('\n');
}

/** An error of the background work of a feature (`jobs`, `realtime`…). */
export function logError(feature: string, error: unknown): void {
  if (!saysUnavailable(error, feature)) console.error(`Unobase: ${feature}: ${errorText(error)}`);
}

/** postgres.js' codes when the database can't be used now. */
export const NO_CONNECTION: ReadonlySet<string> = new Set(['CONNECTION_CLOSED', 'CONNECTION_DESTROYED', 'CONNECTION_ENDED', 'CONNECT_TIMEOUT', 'QUEUE_TIMEOUT']);

/** On an error of a connection to the database that couldn't be opened, copied by postgres.js to each query that waited. */
const NOT_CONNECTED = Symbol('unobase: not connected');

/** The error, or what caused it, of a database that can't be used now: null for any other. */
export function unavailable(error: unknown): Error | null {
  for (let e = error, depth = 0; e instanceof Error && depth <= CAUSES; e = e.cause, depth++) {
    const { code, severity } = e as { code?: unknown; severity?: unknown };
    // FATAL: PostgreSQL ends the connection (stopping, no more of them). A function's RAISE can't, whatever its code.
    if (NOT_CONNECTED in e || NO_CONNECTION.has(String(code)) || severity === 'FATAL') return e;
  }
  return null;
}

/** Whether no connection was free within the time a call waits for one. */
export const isBusy = (error: Error): boolean => (error as { code?: unknown }).code === 'QUEUE_TIMEOUT';

/** The seconds a call waits for a connection to the database, when every one is held: then a 503. */
export const CONNECTION_WAIT_SECONDS = 10;

/** Says, once a minute, that `what` had no database. False for another error: not said. */
export function saysUnavailable(error: unknown, what: string): boolean {
  const e = unavailable(error);
  if (!e) return false;
  if (isBusy(e)) {
    warnSeldom(
      'busy',
      `${what} waited ${CONNECTION_WAIT_SECONDS} s for a connection to the database: every one of db.pool-size is held, by the calls named here as slow (${DOCS}/deploy/README.md#under-load)`,
    );
  } else if (!(NOT_CONNECTED in e)) {
    // Not connected: said by watchConnections, with what to check.
    warnSeldom('lost', `${what} lost its connection to the database: ${e.message}`);
  }
  return true;
}

/** Where postgres.js publishes a connection that couldn't be opened. */
const ATTEMPT_FAILED = 'tracing:postgres:connect:error';

/**
 * Says, once a minute, why connections to the project's database can't be opened: the queries wait for one meanwhile,
 * so none may fail. Returns what ends it.
 */
export function watchConnections(config: UnobaseConfig): () => void {
  const { host, port, name, user } = config.db;
  const listener = (message: unknown) => {
    const attempt = message as { host?: string; port?: number; database?: string; user?: string; error?: unknown };
    const { error } = attempt;
    if (attempt.host !== host || Number(attempt.port) !== port || attempt.database !== name || attempt.user !== user) return;
    if (!(error instanceof Error)) return;
    Object.defineProperty(error, NOT_CONNECTED, { value: true });
    const { code } = error as { code?: unknown };
    warnSeldom(`${place(config)}: ${String(code)}`, connectionMessage(error, config) ?? `${place(config)} refused the connection: ${error.message}`);
  };
  subscribe(ATTEMPT_FAILED, listener);
  return () => void unsubscribe(ATTEMPT_FAILED, listener);
}

const place = ({ db }: UnobaseConfig) => `PostgreSQL at ${db.host}:${db.port} (database '${db.name}', user '${db.user}')`;

/** What to check when PostgreSQL can't be reached or refuses the connection, or null for any other error. */
export function connectionMessage(e: unknown, config: UnobaseConfig): string | null {
  const where = place(config);
  const { message, code } = e as Error & { code?: unknown };
  if (code === '53300' || code === 'QUEUE_TIMEOUT') {
    return `${where} has no connection left for this backend: ${message}. How many it needs: ${DOCS}/deploy/README.md#under-load`;
  }
  switch (connectionProblem(e)) {
    case 'unreachable':
      return (
        `cannot reach ${where}. ` +
        (config.environment === 'local'
          ? 'Is it running? Locally: unobase up'
          : `Check db.host and db.port, and that it accepts connections from this server (${message})`)
      );
    case 'certificate':
      return (
        `${where}: its certificate isn't accepted (db.ssl: verify-full): ${message}. A provider with its own ` +
        `certificate authority: NODE_EXTRA_CA_CERTS=<its .pem file> (${OWN_AUTHORITY})`
      );
    case 'refused':
      return `${where} refused the connection: ${message}`;
    case null:
      return null;
  }
}
