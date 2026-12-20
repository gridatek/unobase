import type { Db } from '@unobase/core';
import { bodySizeOf, methodsOf, publicOf, type RpcArg, type RpcFunction } from './function.ts';

const QUERY = `
  SELECT p.proname                                   AS name,
         p.proretset                                 AS returns_set,
         CAST(t.typtype AS text)                     AS return_kind,
         format_type(p.prorettype, NULL)             AS return_type,
         p.proargnames                               AS arg_names,
         CAST(p.proargmodes AS text[])               AS arg_modes,
         p.pronargs                                  AS arg_count,
         p.pronargdefaults                           AS default_count,
         ARRAY(SELECT format_type(a.oid, NULL)
               FROM unnest(CAST(p.proargtypes AS oid[])) WITH ORDINALITY AS a(oid, pos)
               ORDER BY a.pos)                       AS arg_types,
         -- Each argument's type category, its elements' for an array (whether a query string can carry it: GET).
         ARRAY(SELECT CAST(coalesce(e.typcategory, t2.typcategory) AS text)
               FROM unnest(CAST(p.proargtypes AS oid[])) WITH ORDINALITY AS a(oid, pos)
               JOIN pg_type t2 ON t2.oid = a.oid
               LEFT JOIN pg_type e ON e.oid = t2.typelem AND t2.typcategory = 'A'
               ORDER BY a.pos)                       AS arg_categories,
         CAST(p.provolatile AS text)                 AS volatility,
         obj_description(p.oid, 'pg_proc')           AS comment
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_type t ON t.oid = p.prorettype
  WHERE n.nspname = 'public'
    AND p.prokind = 'f'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = CAST('pg_proc' AS regclass) AND d.objid = p.oid AND d.deptype = 'e')
  ORDER BY p.proname`;

interface CatalogRow {
  name: string;
  returns_set: boolean;
  return_kind: string;
  return_type: string;
  arg_names: string[] | null;
  /** i (in), o (out), b (inout), v (variadic), t (a RETURNS TABLE column); null when all are `in`. */
  arg_modes: string[] | null;
  arg_count: number;
  default_count: number;
  arg_types: string[];
  arg_categories: string[];
  /** i (immutable), s (stable) or v (volatile: it may change data). */
  volatility: string;
  comment: string | null;
}

/**
 * The functions exposed at `POST /rpc/<name>`: every function in the `public` schema, except
 * functions that belong to an extension.
 *
 * Not exposed (with a warning): overloaded names, unnamed / OUT / INOUT / VARIADIC arguments, and functions returning
 * a pseudo-type other than `void` (e.g. `trigger`). `RETURNS TABLE (…)` is exposed, like `SETOF` a row type.
 *
 * The list is cached. In dev mode, at most once per check interval (1 second), the registry reads the latest entry of
 * Flyway's history table; when a migration ran since the last load, it reloads the list. So after
 * `unobase migrate`, new and changed functions are exposed without restarting the backend.
 * Outside dev mode the list is read once (`checkIntervalMs: null`): a deploy restarts the backend.
 */
export class FunctionRegistry {
  static readonly DEFAULT_CHECK_INTERVAL_MS = 1000;

  readonly #db: Db;
  readonly #checkIntervalMs: number | null;
  #functions: Map<string, RpcFunction> | undefined;
  #version = -1;
  #checkedAt = 0;
  #checking: Promise<Map<string, RpcFunction>> | undefined;

  /** @param options.checkIntervalMs how often to look for a new migration: 0 on every call, null never */
  constructor(db: Db, options: { checkIntervalMs?: number | null } = {}) {
    this.#db = db;
    this.#checkIntervalMs =
      options.checkIntervalMs === undefined ? FunctionRegistry.DEFAULT_CHECK_INTERVAL_MS : options.checkIntervalMs;
  }

  async find(name: string): Promise<RpcFunction | undefined> {
    return (await this.all()).get(name);
  }

  all(): Promise<Map<string, RpcFunction>> {
    if (
      this.#functions &&
      (this.#checkIntervalMs === null || performance.now() - this.#checkedAt < this.#checkIntervalMs)
    ) {
      return Promise.resolve(this.#functions);
    }
    // One check at a time: concurrent requests share it.
    this.#checking ??= this.#check(false).finally(() => (this.#checking = undefined));
    return this.#checking;
  }

  /** Reloads the functions from the database catalog now. */
  refresh(): Promise<Map<string, RpcFunction>> {
    return this.#check(true);
  }

  async #check(force: boolean): Promise<Map<string, RpcFunction>> {
    // The last Flyway runs: a row is added to a history table each time a migration or a repeatable script is
    // applied, the framework's or the project's. Ranks only grow, so their sum changes with any new row.
    const [{ version }] = (await this.#db.sql`
      SELECT CAST(
        (SELECT coalesce(max(installed_rank), 0) FROM ub_flyway.schema_history)
        + (SELECT coalesce(max(installed_rank), 0) FROM protected.flyway_schema_history) AS integer) AS version`) as unknown as [
      { version: number },
    ];
    if (force || !this.#functions || version !== this.#version) {
      this.#functions = await this.#load();
      this.#version = version;
    }
    this.#checkedAt = performance.now();
    return this.#functions;
  }

  async #load(): Promise<Map<string, RpcFunction>> {
    const rows = await this.#db.asSystem((sql) => sql.unsafe<CatalogRow[]>(QUERY));
    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
    }

    const result = new Map<string, RpcFunction>();
    const skipped = new Set<string>();
    for (const row of rows) {
      const candidate = toFunction(row);
      const problem = counts.get(row.name)! > 1 ? 'overloaded name' : candidate.problem;
      if (problem) {
        if (!skipped.has(row.name)) {
          skipped.add(row.name);
          console.warn(`Unobase: public.${row.name} is not exposed (${problem})`);
        }
        continue;
      }
      result.set(row.name, candidate.fn!);
    }
    const names = (functions: RpcFunction[]) => `[${functions.map((fn) => fn.name).sort().join(', ')}]`;
    const all = [...result.values()];
    const open = names(all.filter((fn) => fn.public));
    console.log(`Unobase: exposing ${result.size} function(s) at /rpc: ${names(all)}; without a login: ${open}`);
    return result;
  }
}

function toFunction(row: CatalogRow): { fn?: RpcFunction; problem?: string } {
  const modes = row.arg_modes;
  if (modes && modes.some((mode) => mode !== 'i' && mode !== 't')) {
    return { problem: 'OUT, INOUT or VARIADIC arguments are not supported' };
  }
  // RETURNS TABLE (…) of several columns returns `record`: rows, as SETOF a row type.
  const table = !!modes && modes.includes('t');
  if (row.return_kind === 'p' && row.return_type !== 'void' && !(table && row.return_type === 'record')) {
    return { problem: `returns pseudo-type ${row.return_type}` };
  }
  // With argument modes, proargnames names every argument (the table's columns too): the input ones are the `i`s.
  const inputNames = modes ? (row.arg_names ?? []).filter((_, i) => modes[i] === 'i') : row.arg_names;
  const args: RpcArg[] = [];
  for (let i = 0; i < row.arg_count; i++) {
    const name = inputNames?.[i];
    if (!name) {
      return { problem: 'all arguments must have a name' };
    }
    args.push({
      name,
      type: row.arg_types[i]!,
      category: row.arg_categories[i]!,
      hasDefault: i >= row.arg_count - row.default_count,
    });
  }
  // The methods it answers (@method in its comment): what it can't answer is said, and left out.
  const { methods, problems } = methodsOf({ comment: row.comment, volatility: row.volatility, args });
  // Whether visitors may call it (@public).
  const open = publicOf(row.comment);
  if (open.problem) problems.push(open.problem);
  // Its own limit for its body (@max-body-size-kb).
  const size = bodySizeOf(row.comment);
  if (size.problem) problems.push(size.problem);
  const noBody = methods.length > 0 && methods.every((method) => method === 'GET');
  if (size.maxBodySizeKb !== undefined && noBody) {
    problems.push('@max-body-size-kb limits nothing: the function only answers GET, which has no body');
  }
  for (const problem of problems) console.warn(`Unobase: public.${row.name}: ${problem}`);
  if (methods.length === 0) return { problem: 'none of its @method methods can be answered' };
  return {
    fn: {
      name: row.name,
      returnsSet: row.returns_set,
      returnKind: row.return_kind,
      returnType: row.return_type,
      args,
      methods,
      public: open.public,
      ...(size.maxBodySizeKb !== undefined && !noBody && { maxBodySizeKb: size.maxBodySizeKb }),
    },
  };
}
