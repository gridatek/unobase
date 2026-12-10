import type { Db } from '@unobase/core';
import { methodsOf, type RpcArg, type RpcFunction, type Shape, SNAKE_CASE } from './function.ts';

const QUERY = `
  SELECT p.proname                                   AS name,
         p.proretset                                 AS returns_set,
         CAST(t.typtype AS text)                     AS return_kind,
         format_type(p.prorettype, NULL)             AS return_type,
         CAST(p.prorettype AS text)                  AS return_oid,
         CAST(p.proallargtypes AS text[])            AS all_arg_oids,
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

/**
 * The types a result is made of, from the result types ($1): a composite type's fields, an array's element type, a
 * domain's base type, recursively (docs/get-started/backend.md, "Endpoints": the fields get their JSON names).
 */
const TYPES = `
  WITH RECURSIVE needed (oid) AS (
    SELECT CAST(x AS oid) FROM unnest(CAST($1 AS text[])) AS x
    UNION
    SELECT inner_type.oid
    FROM needed
    JOIN pg_type t ON t.oid = needed.oid
    CROSS JOIN LATERAL (
      SELECT a.atttypid AS oid FROM pg_attribute a
      WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
      UNION ALL SELECT t.typelem WHERE t.typcategory = 'A' AND t.typelem <> 0
      UNION ALL SELECT t.typbasetype WHERE t.typtype = 'd'
    ) AS inner_type
  )
  SELECT CAST(t.oid AS text) AS oid, CAST(t.typtype AS text) AS kind, CAST(t.typcategory AS text) AS category,
         CAST(t.typelem AS text) AS element, CAST(t.typbasetype AS text) AS base,
         coalesce((SELECT json_agg(json_build_object('name', a.attname, 'type', CAST(a.atttypid AS text)) ORDER BY a.attnum)
                   FROM pg_attribute a
                   WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped),
                  CAST('[]' AS json)) AS fields
  FROM needed JOIN pg_type t ON t.oid = needed.oid`;

/**
 * The columns of the project's tables, views and composite types (not the framework's ub_ schemas, nor PostgreSQL's),
 * for the naming warnings (dev mode).
 */
const COLUMNS = `
  SELECT n.nspname AS schema, c.relname AS table, a.attname AS column
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'c')
    AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname NOT LIKE 'ub\\_%' AND n.nspname <> 'information_schema'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = CAST('pg_class' AS regclass) AND d.objid = c.oid AND d.deptype = 'e')
  ORDER BY n.nspname, c.relname, a.attnum`;

/** A column of the project's, for the naming warnings. */
export interface ColumnName {
  schema: string;
  table: string;
  column: string;
}

const NAMING_HINT = 'SQL names are snake_case, the API gives them in camelCase (docs/get-started/backend.md, "Endpoints")';

/**
 * The SQL names not in snake_case, as warnings (dev mode): the exposed functions', their arguments', the fields of
 * their results (each name once), the project's tables' and columns'. Such a name is answered as written, not in
 * camelCase.
 */
export function namingWarnings(functions: readonly RpcFunction[], columns: readonly ColumnName[]): string[] {
  const warnings: string[] = [];
  const warn = (what: string) => warnings.push(`${what} is not snake_case: ${NAMING_HINT}`);
  const fields = new Set<string>();
  const walk = (shape: Shape, fn: string) => {
    if (shape.kind === 'array') walk(shape.of, fn);
    if (shape.kind !== 'object') return;
    for (const field of shape.fields) {
      if (!SNAKE_CASE.test(field.name) && !fields.has(field.name)) {
        fields.add(field.name);
        warn(`public.${fn}'s result field ${field.name}`);
      }
      walk(field.shape, fn);
    }
  };
  for (const fn of functions) {
    if (!SNAKE_CASE.test(fn.name)) warn(`public.${fn.name}`);
    for (const arg of fn.args) if (!SNAKE_CASE.test(arg.name)) warn(`public.${fn.name}'s argument ${arg.name}`);
    if (fn.result) walk(fn.result, fn.name);
  }
  const tables = new Set<string>();
  for (const { schema, table, column } of columns) {
    if (!SNAKE_CASE.test(table) && !tables.has(`${schema}.${table}`)) {
      tables.add(`${schema}.${table}`);
      warn(`${schema}.${table}`);
    }
    if (!SNAKE_CASE.test(column)) warn(`${schema}.${table}.${column}`);
  }
  return warnings;
}

interface TypeRow {
  oid: string;
  kind: string;
  category: string;
  element: string;
  base: string;
  fields: { name: string; type: string }[];
}

const VALUE: Shape = { kind: 'value' };

/** The shape of a value of this type: an object for a composite type, an array, else a value. */
function shapeOf(oid: string, types: ReadonlyMap<string, TypeRow>, depth = 0): Shape {
  const type = types.get(oid);
  if (!type || depth > 32) return VALUE;
  if (type.kind === 'd') return shapeOf(type.base, types, depth + 1);
  if (type.category === 'A' && type.element !== '0') return { kind: 'array', of: shapeOf(type.element, types, depth + 1) };
  if (type.kind === 'c') {
    return { kind: 'object', fields: type.fields.map((f) => ({ name: f.name, shape: shapeOf(f.type, types, depth + 1) })) };
  }
  return VALUE;
}

interface CatalogRow {
  name: string;
  returns_set: boolean;
  return_kind: string;
  return_type: string;
  return_oid: string;
  /** Every argument's type, the RETURNS TABLE columns' too; null when all are `in`. */
  all_arg_oids: string[] | null;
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
  readonly #warnNaming: boolean;
  /** The naming warnings already logged: each once, not at every reload. */
  readonly #warned = new Set<string>();
  #functions: Map<string, RpcFunction> | undefined;
  #version = -1;
  #checkedAt = 0;
  #checking: Promise<Map<string, RpcFunction>> | undefined;

  /**
   * @param options.checkIntervalMs how often to look for a new migration: 0 on every call, null never
   * @param options.warnNaming log the SQL names that aren't snake_case (dev mode)
   */
  constructor(db: Db, options: { checkIntervalMs?: number | null; warnNaming?: boolean } = {}) {
    this.#db = db;
    this.#warnNaming = options.warnNaming ?? false;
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
    // The types the results are made of: their fields get their JSON names.
    const resultTypes = rows.flatMap((row) => [row.return_oid, ...(row.all_arg_oids ?? [])]);
    const types = new Map(
      (await this.#db.asSystem((sql) => sql.unsafe<TypeRow[]>(TYPES, [resultTypes]))).map((t) => [t.oid, t]),
    );
    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
    }

    const result = new Map<string, RpcFunction>();
    const skipped = new Set<string>();
    for (const row of rows) {
      const candidate = toFunction(row, types);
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
    console.log(`Unobase: exposing ${result.size} function(s) at /rpc: [${[...result.keys()].sort().join(', ')}]`);
    if (this.#warnNaming) {
      const columns = await this.#db.asSystem((sql) => sql.unsafe<ColumnName[]>(COLUMNS));
      for (const warning of namingWarnings([...result.values()], columns)) {
        if (this.#warned.has(warning)) continue;
        this.#warned.add(warning);
        console.warn(`Unobase: warning: ${warning}`);
      }
    }
    return result;
  }
}

function toFunction(row: CatalogRow, types: ReadonlyMap<string, TypeRow>): { fn?: RpcFunction; problem?: string } {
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
  for (const problem of problems) console.warn(`Unobase: public.${row.name}: ${problem}`);
  if (methods.length === 0) return { problem: 'none of its @method methods can be answered' };
  // One result: RETURNS TABLE (…) of several columns is a row of those columns; anything else, its type's shape.
  const columns = (row.arg_names ?? []).flatMap((name, i) => (modes?.[i] === 't' ? [{ name, type: row.all_arg_oids![i]! }] : []));
  const result: Shape =
    table && row.return_type === 'record'
      ? { kind: 'object', fields: columns.map((c) => ({ name: c.name, shape: shapeOf(c.type, types) })) }
      : shapeOf(row.return_oid, types);
  return {
    fn: {
      name: row.name,
      returnsSet: row.returns_set,
      returnKind: row.return_kind,
      returnType: row.return_type,
      args,
      methods,
      result,
    },
  };
}
