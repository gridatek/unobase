/**
 * The project's types, declared once in its backend: `ub.db.fn` then knows its SQL functions (docs/database/types.md).
 *
 *     declare module '@unobase/core' {
 *       interface ProjectTypes {
 *         database: Database;
 *       }
 *     }
 */
export interface ProjectTypes {}

/**
 * The SQL functions of the project's database, as `unobase types` writes them. Not declared: any name, nothing checked, as
 * the rows of an untyped query.
 */
export type DatabaseFunctions = ProjectTypes extends { database: { fn: { Functions: infer F } } }
  ? { readonly [K in keyof F]: DatabaseFunction<F[K]> }
  : Record<string, any>;

type DatabaseFunction<F> = F extends { Args: infer A; Returns: infer R } ? (...args: Arguments<A>) => Promise<R> : never;

/** A function's arguments, left out when none is required. As `client.rpc` takes them (@unobase/client). */
type Arguments<A> = [A] extends [never] ? [args?: Record<PropertyKey, never>] : Record<PropertyKey, never> extends A ? [args?: A] : [args: A];

/** `ub.db.fn`: a name is known only when it is called, the database having them. */
export function databaseFunctions(call: (name: string, args?: object) => Promise<unknown>): DatabaseFunctions {
  return new Proxy({}, { get: (_, name) => (args?: object) => call(String(name), args) }) as DatabaseFunctions;
}
