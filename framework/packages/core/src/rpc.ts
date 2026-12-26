/**
 * The project's types, declared once in its backend: `ub.rpc` then knows its SQL functions (docs/database/types.md).
 *
 *     declare module '@unobase/core' {
 *       interface ProjectTypes {
 *         database: Database;
 *       }
 *     }
 */
export interface ProjectTypes {}

/** Those of the project's database, as `unobase types` writes them; not declared: any function, its result unknown. */
type Functions = ProjectTypes extends { database: { fn: { Functions: infer F } } }
  ? F
  : Record<string, { Args: object; Returns: unknown }>;

type ArgsOf<F> = F extends { Args: infer A } ? A : never;
type ReturnsOf<F> = F extends { Returns: infer R } ? R : never;

/** A function's arguments, left out when none is required. As `client.rpc` takes them (@unobase/client). */
type RpcArgs<A> = [A] extends [never] ? [args?: Record<PropertyKey, never>] : Record<PropertyKey, never> extends A ? [args?: A] : [args: A];

/** `ub.rpc`. */
export type Rpc = <K extends keyof Functions & string>(
  name: K,
  ...args: RpcArgs<ArgsOf<Functions[K]>>
) => Promise<ReturnsOf<Functions[K]>>;
