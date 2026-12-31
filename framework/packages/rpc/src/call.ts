import { ApiError, type TransactionSql } from '@unobase/core';
import { databaseFunctions, type KeyedCall, once, type PoolDb, traceFunction } from '@unobase/core/internal';

import { argumentProblem, bodyFor, isVoid, querySql, readingSql, type RpcArg, type RpcFunction } from './function.ts';
import type { FunctionRegistry } from './registry.ts';

/** The arguments of a call: as they were sent, for PostgreSQL, and read, to check their names and JSON types. */
export interface Arguments {
  json: string;
  given: Record<string, unknown>;
}

/** What a PostgreSQL error says of itself, as postgres.js gives it. */
export type DatabaseError = Error & { code?: string; routine?: string; where?: string };

/** Runs a call in a transaction: whose it is and how long it may take are the caller's. */
type Transaction = <T>(work: (sql: TransactionSql) => Promise<T>) => Promise<T>;

/** `ub.db.fn`: calls from the backend's code, part of the open transaction, else as who is calling. */
export function functionsFromNode(functions: FunctionRegistry, db: PoolDb): PoolDb['fn'] {
  return databaseFunctions(async (name, args = {}) => {
    const asks = `ub.db.fn.${name}()`;
    const fn = await functions.find(name);
    if (!fn) throw new Error(`Unobase: ${asks}: there is no fn.${name}, or the startup's log says why it isn't exposed`);
    const result = await callFunction((work) => db.joined(asks, work), fn, jsonArguments(JSON.stringify(args)));
    return isVoid(fn) ? undefined : JSON.parse(result ?? 'null');
  });
}

/** Calls the function: its result as PostgreSQL writes it in JSON, null for a void one. `keyed`: once for its key. */
export async function callFunction(
  transaction: Transaction,
  fn: RpcFunction,
  { json, given }: Arguments,
  keyed: KeyedCall | null = null,
): Promise<string | null> {
  const problem = argumentProblem(fn, given);
  if (problem) throw ApiError.badRequest(problem.code, problem.message);
  const names = new Set(Object.keys(given));
  let body: string;
  try {
    body = bodyFor(fn, json);
  } catch (e) {
    // JavaScript's own limit, before PostgreSQL's.
    throw e instanceof RangeError ? nestedTooDeeply() : e;
  }
  try {
    // The arguments ($1) are in the SQL only when some are passed: PostgreSQL refuses a parameter it doesn't use.
    return await traceFunction(`fn.${fn.name}`, () =>
      transaction((sql) => {
        const run = async () => {
          const rows = await sql.unsafe(querySql(fn, names), names.size > 0 ? [body] : []).values();
          return isVoid(fn) || rows.length === 0 ? null : (rows[0]![0] as string | null);
        };
        return keyed ? once(sql, keyed, run) : run();
      }),
    );
  } catch (error) {
    const e = error as DatabaseError;
    // Without a `where`, no function was running: the arguments, or the function's SQL as part of the call's.
    if (!e.where && e.code === '54001') throw nestedTooDeeply();
    if (!e.where && /^2[23]/.test(e.code ?? '')) {
      const arg = await unreadable(transaction, fn.args.filter((arg) => names.has(arg.name)), body, e);
      if (arg) e.message = `${arg.name}: ${e.message}`;
    }
    throw e;
  }
}

const nestedTooDeeply = () => ApiError.badRequest('invalid_body', 'The request body is nested too deeply');

/** The argument whose value gives this error: PostgreSQL says what it can't read, not where it was. */
async function unreadable(transaction: Transaction, args: readonly RpcArg[], json: string, error: Error): Promise<RpcArg | undefined> {
  let read: RpcArg | undefined;
  try {
    await transaction(async (sql) => {
      // The arguments themselves first: their error is no argument's.
      await sql.unsafe('SELECT CAST(CAST($1 AS text) AS jsonb) IS NULL', [json]);
      for (read of args) await sql.unsafe(readingSql(read), [json]);
    });
  } catch (failure) {
    if ((failure as Error).message === error.message) return read;
  }
  return undefined;
}

/** The arguments in a JSON text: an empty one is none. */
export function jsonArguments(text: string): Arguments {
  const json = text.trim() === '' ? '{}' : text;
  let given: unknown;
  try {
    given = JSON.parse(json);
  } catch {
    throw ApiError.badRequest('invalid_input', 'invalid input syntax for type json');
  }
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    throw ApiError.badRequest('invalid_body', 'The request body must be a JSON object of named arguments');
  }
  return { json, given: given as Record<string, unknown> };
}
