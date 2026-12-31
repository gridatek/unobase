import type { Db, Sql } from '@unobase/core';
import { bodySizeOf, methodsOf, publicOf, rateLimitOf, type RpcArg, type RpcFunction, type ValueType } from './function.ts';

const QUERY = `
  SELECT p.proname                                   AS name,
         p.proretset                                 AS returns_set,
         CAST(t.typtype AS text)                     AS return_kind,
         format_type(p.prorettype, NULL)             AS return_type,
         p.proargnames                               AS arg_names,
         CAST(p.proargmodes AS text[])               AS arg_modes,
         p.pronargs                                  AS arg_count,
         p.pronargdefaults                           AS default_count,
         -- -1: without a length, but as a name that means the type. (NULL: char(2) is character, which means char(1).)
         ARRAY(SELECT format_type(a.oid, -1)
               FROM unnest(CAST(p.proargtypes AS oid[])) WITH ORDINALITY AS a(oid, pos)
               ORDER BY a.pos)                       AS arg_types,
         ARRAY(SELECT CAST(CAST(pg_basetype(a.oid) AS oid) AS text)
               FROM unnest(CAST(p.proargtypes AS oid[])) WITH ORDINALITY AS a(oid, pos)
               ORDER BY a.pos)                       AS arg_values,
         CAST(p.provolatile AS text)                 AS volatility,
         obj_description(p.oid, 'pg_proc')           AS comment
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_type t ON t.oid = p.prorettype
  WHERE n.nspname = 'fn'
    AND p.prokind = 'f'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = CAST('pg_proc' AS regclass) AND d.objid = p.oid AND d.deptype = 'e')
  ORDER BY p.proname`;

/** The types of the arguments, and those they are made of: a list's elements, a composite type's fields. Domains: the type under them. */
const TYPES = `
  WITH RECURSIVE used(oid) AS (
    SELECT CAST(pg_basetype(a.oid) AS oid)
    FROM pg_proc p, unnest(CAST(p.proargtypes AS oid[])) AS a(oid)
    WHERE p.pronamespace = CAST('fn' AS regnamespace)
    UNION
    SELECT CAST(pg_basetype(part.oid) AS oid)
    FROM used
    JOIN pg_type t ON t.oid = used.oid
    CROSS JOIN LATERAL (
      SELECT t.typelem WHERE t.typcategory = 'A'
      UNION ALL
      SELECT a.atttypid FROM pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
    ) AS part(oid)
  )
  SELECT CAST(t.oid AS text)                                                     AS id,
         t.typname                                                               AS name,
         CAST(t.typcategory AS text)                                             AS category,
         t.typtype = 'p'                                                         AS pseudo,
         CASE WHEN t.typcategory = 'A'
              THEN CAST(CAST(pg_basetype(t.typelem) AS oid) AS text) END         AS element,
         (SELECT jsonb_object_agg(a.attname, CAST(CAST(pg_basetype(a.atttypid) AS oid) AS text))
          FROM pg_attribute a
          WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped) AS fields
  FROM used
  JOIN pg_type t ON t.oid = used.oid`;

interface TypeRow {
  id: string;
  name: string;
  category: string;
  pseudo: boolean;
  element: string | null;
  fields: Record<string, string> | null;
}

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
  /** The ids of the types under them (TYPES). */
  arg_values: string[];
  /** i (immutable), s (stable) or v (volatile: it may change data). */
  volatility: string;
  comment: string | null;
}

/** The `fn` schema: what is exposed of it, and what isn't, or not as it was meant. */
export interface Exposed {
  functions: Map<string, RpcFunction>;
  /** The others, each with why: "overloaded name"… */
  refused: Map<string, string>;
  /** The hints that aren't followed, each with its function. */
  hints: string[];
}

/**
 * The functions exposed at `POST /api/rpc/<name>`: every function in the `fn` schema, except functions that belong to an
 * extension. The only definition of them: the API's, its document's (openapi) and the types' (`unobase types`).
 *
 * Refused: overloaded names, unnamed / OUT / INOUT / VARIADIC arguments, those of a pseudo-type (`anyelement`), functions
 * returning a pseudo-type other than `void` (e.g. `trigger`), those that can't answer any of their `@method` methods, and
 * those whose `@rate-limit` isn't one.
 * `RETURNS TABLE (…)` is exposed, like `SETOF` a row type.
 */
export async function exposedFunctions(sql: Sql): Promise<Exposed> {
  // Of one moment: a migration may be running.
  const { rows, types } = await sql.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (tx) => ({
    rows: await tx.unsafe<CatalogRow[]>(QUERY),
    types: typesOf(await tx.unsafe<TypeRow[]>(TYPES)),
  }));
  const counts = new Map<string, number>();
  for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1);

  const exposed: Exposed = { functions: new Map(), refused: new Map(), hints: [] };
  for (const row of rows) {
    const { fn, problem, hints = [] } = counts.get(row.name)! > 1 ? { problem: 'overloaded name' } : toFunction(row, types);
    exposed.hints.push(...hints.map((hint) => `fn.${row.name}: ${hint}`));
    if (fn) exposed.functions.set(row.name, fn);
    else exposed.refused.set(row.name, problem!);
  }
  return exposed;
}

/**
 * The exposed functions ({@link exposedFunctions}), with what they are in the log.
 *
 * The list is cached. In dev mode, at most once per check interval (1 second), the registry reads the latest entry of
 * Flyway's history tables; when another migration ran since the last load, it reloads the list. So after
 * `unobase migrate` or `unobase db-reset`, new and changed functions are exposed without restarting the backend.
 * Outside dev mode the list is read once (`checkIntervalMs: null`): a deploy restarts the backend.
 */
export class FunctionRegistry {
  static readonly DEFAULT_CHECK_INTERVAL_MS = 1000;

  readonly #db: Pick<Db, 'sql'>;
  readonly #checkIntervalMs: number | null;
  #functions: Map<string, RpcFunction> | undefined;
  #version = '';
  #checkedAt = 0;
  #checking: Promise<Map<string, RpcFunction>> | undefined;

  /** @param options.checkIntervalMs how often to look for a new migration: 0 on every call, null never */
  constructor(db: Pick<Db, 'sql'>, options: { checkIntervalMs?: number | null } = {}) {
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
    this.#checking ??= this.#check().finally(() => (this.#checking = undefined));
    return this.#checking;
  }

  async #check(): Promise<Map<string, RpcFunction>> {
    // The last Flyway runs: a row is added to a history table each time a migration or a repeatable script is applied,
    // the framework's or the project's. With its time: a database made again has the same number of them.
    const [{ version }] = (await this.#db.sql`
      SELECT concat_ws(' ',
        (SELECT concat_ws(' ', installed_rank, installed_on) FROM ub.flyway_schema_history ORDER BY installed_rank DESC LIMIT 1),
        (SELECT concat_ws(' ', installed_rank, installed_on) FROM public.flyway_schema_history ORDER BY installed_rank DESC LIMIT 1)
      ) AS version`) as unknown as [{ version: string }];
    if (!this.#functions || version !== this.#version) {
      this.#functions = await this.#load();
      this.#version = version;
    }
    this.#checkedAt = performance.now();
    return this.#functions;
  }

  async #load(): Promise<Map<string, RpcFunction>> {
    const { functions, refused, hints } = await exposedFunctions(this.#db.sql);
    for (const hint of hints) console.warn(`Unobase: ${hint}`);
    for (const [name, problem] of refused) console.warn(`Unobase: fn.${name} is not exposed (${problem})`);
    const names = (functions: RpcFunction[]) => `[${functions.map((fn) => fn.name).sort().join(', ')}]`;
    const all = [...functions.values()];
    const open = names(all.filter((fn) => fn.public));
    console.log(`Unobase: exposing ${functions.size} function(s) at /api/rpc: ${names(all)}; without a login: ${open}`);
    return functions;
  }
}

type Types = ReadonlyMap<string, ValueType & { pseudo: boolean }>;

/** The types by id, each with its parts. */
function typesOf(rows: readonly TypeRow[]): Types {
  const types = new Map(rows.map(({ id, name, category, pseudo }) => [id, { name, category, pseudo } as ValueType & { pseudo: boolean }]));
  for (const { id, element, fields } of rows) {
    const type = types.get(id)!;
    if (element) type.element = types.get(element);
    if (fields) type.fields = new Map(Object.entries(fields).map(([name, field]) => [name, types.get(field)!]));
  }
  return types;
}

/** The function, or the problem why it isn't exposed; and the hints of its comment that aren't followed. */
function toFunction(row: CatalogRow, types: Types): { fn?: RpcFunction; problem?: string; hints?: string[] } {
  const modes = row.arg_modes;
  if (modes && modes.some((mode) => mode !== 'i' && mode !== 't')) {
    return { problem: 'OUT, INOUT or VARIADIC arguments are not supported' };
  }
  // RETURNS TABLE (…) of several columns returns `record`: rows, as SETOF a row type.
  const columns = (row.arg_names ?? []).filter((_, i) => modes?.[i] === 't');
  if (row.return_kind === 'p' && row.return_type !== 'void' && !(columns.length > 0 && row.return_type === 'record')) {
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
    const type = row.arg_types[i]!;
    const value = types.get(row.arg_values[i]!)!;
    if (value.pseudo) {
      return { problem: `${name} has the pseudo-type ${type}` };
    }
    args.push({
      name,
      type,
      value,
      hasDefault: i >= row.arg_count - row.default_count,
    });
  }
  // The methods it answers (@method in its comment): what it can't answer is said, and left out.
  const { methods, problems: hints } = methodsOf({ comment: row.comment, volatility: row.volatility, args });
  // Whether visitors may call it (@public).
  const open = publicOf(row.comment);
  if (open.problem) hints.push(open.problem);
  // Its own limit for its body (@max-body-size-kb).
  const size = bodySizeOf(row.comment);
  if (size.problem) hints.push(size.problem);
  const noBody = methods.length > 0 && methods.every((method) => method === 'GET');
  if (size.maxBodySizeKb !== undefined && noBody) {
    hints.push('@max-body-size-kb limits nothing: the function only answers GET, which has no body');
  }
  // How many calls a user or a visitor may make (@rate-limit): never exposed without the limit it was meant to have.
  const { rateLimit, problem } = rateLimitOf(row.comment);
  if (problem) return { problem, hints };
  if (methods.length === 0) return { problem: 'none of its @method methods can be answered', hints };
  return {
    hints,
    fn: {
      name: row.name,
      returnsSet: row.returns_set,
      ...(columns.length === 1 && { onlyColumn: columns[0] }),
      returnType: row.return_type,
      args,
      methods,
      public: open.public,
      ...(size.maxBodySizeKb !== undefined && !noBody && { maxBodySizeKb: size.maxBodySizeKb }),
      ...(rateLimit && { rateLimit }),
    },
  };
}
