import type { Db } from '../db.ts';
import type { RpcArg, RpcFunction } from './function.ts';

const QUERY = `
  SELECT p.proname                                   AS name,
         p.proretset                                 AS returns_set,
         CAST(t.typtype AS text)                     AS return_kind,
         format_type(p.prorettype, NULL)             AS return_type,
         p.proargnames                               AS arg_names,
         p.proargmodes IS NOT NULL                   AS has_arg_modes,
         p.pronargs                                  AS arg_count,
         p.pronargdefaults                           AS default_count,
         ARRAY(SELECT format_type(a.oid, NULL)
               FROM unnest(CAST(p.proargtypes AS oid[])) WITH ORDINALITY AS a(oid, pos)
               ORDER BY a.pos)                       AS arg_types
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
  has_arg_modes: boolean;
  arg_count: number;
  default_count: number;
  arg_types: string[];
}

/**
 * The functions exposed at `POST /rpc/<name>` (FunctionRegistry.java): every function in the `public` schema, except
 * functions that belong to an extension.
 *
 * Not exposed (with a warning): overloaded names, unnamed / OUT / VARIADIC arguments, and functions returning a
 * pseudo-type other than `void` (e.g. `trigger`). Loaded on first use and cached; {@link refresh} reloads.
 */
export class FunctionRegistry {
  readonly #db: Db;
  #functions: Promise<Map<string, RpcFunction>> | undefined;

  constructor(db: Db) {
    this.#db = db;
  }

  async find(name: string): Promise<RpcFunction | undefined> {
    return (await this.all()).get(name);
  }

  all(): Promise<Map<string, RpcFunction>> {
    if (!this.#functions) {
      this.#functions = this.#load();
      // A failed load is retried on the next call.
      this.#functions.catch(() => (this.#functions = undefined));
    }
    return this.#functions;
  }

  /** Reloads the functions from the database catalog. */
  refresh(): Promise<Map<string, RpcFunction>> {
    this.#functions = undefined;
    return this.all();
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
          console.warn(`Monobase: public.${row.name} is not exposed (${problem})`);
        }
        continue;
      }
      result.set(row.name, candidate.fn!);
    }
    console.log(`Monobase: exposing ${result.size} function(s) at /rpc: [${[...result.keys()].sort().join(', ')}]`);
    return result;
  }
}

function toFunction(row: CatalogRow): { fn?: RpcFunction; problem?: string } {
  if (row.has_arg_modes) {
    return { problem: 'OUT, INOUT, VARIADIC or TABLE arguments are not supported' };
  }
  if (row.return_kind === 'p' && row.return_type !== 'void') {
    return { problem: `returns pseudo-type ${row.return_type}` };
  }
  const args: RpcArg[] = [];
  for (let i = 0; i < row.arg_count; i++) {
    const name = row.arg_names?.[i];
    if (!name) {
      return { problem: 'all arguments must have a name' };
    }
    args.push({ name, type: row.arg_types[i]!, hasDefault: i >= row.arg_count - row.default_count });
  }
  return {
    fn: {
      name: row.name,
      returnsSet: row.returns_set,
      returnKind: row.return_kind,
      returnType: row.return_type,
      args,
    },
  };
}
