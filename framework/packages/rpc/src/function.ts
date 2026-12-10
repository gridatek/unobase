/**
 * An exposed SQL function (from the `public` schema), as read from the PostgreSQL catalog.
 */
export interface RpcFunction {
  name: string;
  /** `RETURNS SETOF …` or `RETURNS TABLE (…)`. */
  returnsSet: boolean;
  /** `pg_type.typtype` of the return type: `c` composite (row), `b` base, `p` pseudo… */
  returnKind: string;
  /** For example `integer`, `protected.projects`, `void`. */
  returnType: string;
  /** Input arguments, in order. */
  args: RpcArg[];
  /** The HTTP methods it answers (`@method` in its comment), the main one first. Not given: POST. */
  methods?: readonly RpcMethod[];
  /**
   * What one result is (one row of a `SETOF` or `RETURNS TABLE`), from the catalog: its fields are renamed to their
   * JSON names (docs/get-started/backend.md, "Endpoints"). Not given: a value, as PostgreSQL writes it.
   */
  result?: Shape;
}

/** A result's structure: a value, an object (a row, a composite type) with its fields, or an array. */
export type Shape = { kind: 'value' } | { kind: 'object'; fields: readonly Field[] } | { kind: 'array'; of: Shape };

/** A field of a row or a composite type: its SQL name, and what it holds. */
export interface Field {
  name: string;
  shape: Shape;
}

/** A snake_case SQL name: lowercase letters, digits and _. Only these get a camelCase JSON name. */
export const SNAKE_CASE = /^[a-z_][a-z0-9_]*$/;

/**
 * A SQL name's name in JSON (docs/get-started/backend.md, "Endpoints"): snake_case in PostgreSQL, camelCase in the API
 * (`created_at` is `createdAt`). Any other name is kept as written (the backend warns about it in dev mode).
 * framework/packages/openapi/spec/openapi-functions.sql computes the same, for the spec and the generated types.
 */
export function jsonName(name: string): string {
  if (!SNAKE_CASE.test(name)) return name;
  const joined = name.replace(/_+([a-z0-9])/g, (_, c: string) => c.toUpperCase()).replaceAll('_', '');
  return joined.charAt(0).toLowerCase() + joined.slice(1);
}

/** Whether a shape has a field to rename: otherwise PostgreSQL's own JSON (to_jsonb) is the answer as it is. */
function renames(shape: Shape): boolean {
  if (shape.kind === 'object') return shape.fields.some((f) => jsonName(f.name) !== f.name || renames(f.shape));
  return shape.kind === 'array' && renames(shape.of);
}

/** jsonb_build_object takes at most 100 arguments: 50 fields, then another object, joined with ||. */
const FIELDS_PER_OBJECT = 50;

/**
 * The JSON of a value of this shape, built by PostgreSQL (so its numbers stay exact): the fields of objects by their
 * JSON names, a jsonb value as written (it is data). `depth` names the subqueries of nested arrays apart.
 */
function jsonExpression(shape: Shape, value: string, depth = 0): string {
  if (!renames(shape)) return `to_jsonb(${value})`;
  if (shape.kind === 'object') {
    const pairs = shape.fields.map((f) => `${literal(jsonName(f.name))}, ${jsonExpression(f.shape, `(${value}).${ident(f.name)}`, depth)}`);
    const objects: string[] = [];
    for (let i = 0; i < pairs.length; i += FIELDS_PER_OBJECT) {
      objects.push(`jsonb_build_object(${pairs.slice(i, i + FIELDS_PER_OBJECT).join(', ')})`);
    }
    // A composite value that is NULL (not a row of NULL fields): null, as to_jsonb would give.
    return `CASE WHEN to_jsonb(${value}) IS NULL THEN NULL ELSE ${objects.join(' || ')} END`;
  }
  const array = shape as { kind: 'array'; of: Shape };
  const g = `g${depth}`;
  const element = jsonExpression(array.of, `(${value})[${g}.i]`, depth + 1);
  return (
    `CASE WHEN ${value} IS NULL THEN NULL ELSE coalesce((SELECT jsonb_agg(${element} ORDER BY ${g}.i) ` +
    `FROM generate_subscripts(${value}, 1) AS ${g}(i)), CAST('[]' AS jsonb)) END`
  );
}

export interface RpcArg {
  name: string;
  type: string;
  /** PostgreSQL's category of its type (`pg_type.typcategory`), of its elements' for an array: S text, N number… */
  category?: string;
  hasDefault: boolean;
}

/** The methods a function can answer (docs/get-started/backend.md, "Endpoints"). */
export const RPC_METHODS = ['GET', 'QUERY', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type RpcMethod = (typeof RPC_METHODS)[number];

/** Safe methods: they only read, so the function must not change data. */
const READING = new Set<RpcMethod>(['GET', 'QUERY']);

/** Types a query string carries (GET): text, numbers, booleans, dates, times, enums, and uuid; arrays of them. */
const QUERY_STRING_CATEGORIES = new Set(['S', 'N', 'B', 'D', 'T', 'E']);

/**
 * The methods a function answers, from the `@method` hint of its comment, on a line of its own (`@method get, query`):
 * the first is its main one. No hint: POST. GET and QUERY only read, so they need a STABLE or IMMUTABLE function
 * (`volatility`: `pg_proc.provolatile`, i, s or v); GET takes its arguments from the query string, so simple types
 * only. What can't be answered is left out, with the reason.
 */
export function methodsOf(fn: { comment: string | null; volatility: string; args: readonly RpcArg[] }): {
  methods: RpcMethod[];
  problems: string[];
} {
  const hint = /(?:^|\n)@method[ \t]+([^\n]*)/.exec(fn.comment ?? '');
  if (!hint) return { methods: ['POST'], problems: [] };
  const methods: RpcMethod[] = [];
  const problems: string[] = [];
  for (const word of hint[1]!.split(/[\s,]+/).filter(Boolean)) {
    const method = word.toUpperCase() as RpcMethod;
    const at = `@method ${word.toLowerCase()}`;
    if (!(RPC_METHODS as readonly string[]).includes(method)) {
      problems.push(`${at}: not a method (${RPC_METHODS.map((m) => m.toLowerCase()).join(', ')})`);
      continue;
    }
    if (methods.includes(method)) continue;
    if (READING.has(method) && fn.volatility === 'v') {
      problems.push(`${at}: GET and QUERY only read, so the function must be STABLE or IMMUTABLE`);
      continue;
    }
    const complex = method === 'GET' ? fn.args.find((arg) => !inQueryString(arg)) : undefined;
    if (complex) {
      problems.push(
        `${at}: its arguments come from the query string (text, numbers, booleans, dates, uuids, enums, arrays of them), ` +
          `not ${complex.name} ${complex.type}: QUERY takes a JSON body`,
      );
      continue;
    }
    methods.push(method);
  }
  return { methods, problems };
}

/** Whether a query string can carry the argument: a simple type, or an array of one. */
function inQueryString(arg: RpcArg): boolean {
  return QUERY_STRING_CATEGORIES.has(arg.category ?? '') || arg.type.replace(/\[\]$/, '') === 'uuid';
}

/** Quotes an identifier: `my"name` becomes `"my""name"`. */
export function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Quotes a string literal: `it's` becomes `'it''s'`. */
export function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** The JSON request body, bound as the only parameter. Cast to text first so postgres.js sends it as is. */
const BODY = 'CAST(CAST($1 AS text) AS jsonb)';

export function isVoid(fn: RpcFunction): boolean {
  return !fn.returnsSet && fn.returnType === 'void';
}

/**
 * The SQL call, e.g. `public."create_project"("project_name" => CAST(… AS text))`. Values are read from the JSON body,
 * by their JSON names (`projectName`). Only provided arguments are passed, so SQL defaults apply to the others.
 */
export function callSql(fn: RpcFunction, provided: ReadonlySet<string>): string {
  const params = fn.args
    .filter((arg) => provided.has(jsonName(arg.name)))
    .map((arg) => `${ident(arg.name)} => ${valueExpression(arg)}`)
    .join(', ');
  return `public.${ident(fn.name)}(${params})`;
}

function valueExpression(arg: RpcArg): string {
  // The client names it in camelCase (docs/get-started/backend.md, "Endpoints").
  const key = literal(jsonName(arg.name));
  if (arg.type === 'json' || arg.type === 'jsonb') {
    return `CAST((${BODY} -> ${key}) AS ${arg.type})`;
  }
  if (arg.type.endsWith('[]')) {
    return `CAST(ARRAY(SELECT jsonb_array_elements_text(${BODY} -> ${key})) AS ${arg.type})`;
  }
  return `CAST((${BODY} ->> ${key}) AS ${arg.type})`;
}

/** The full query: one row, one column, the result as JSON text (nothing useful for void functions). */
export function querySql(fn: RpcFunction, provided: ReadonlySet<string>): string {
  const call = callSql(fn, provided);
  if (isVoid(fn)) {
    return `SELECT ${call}`;
  }
  const result = fn.result ?? { kind: 'value' };
  if (fn.returnsSet) {
    return `SELECT CAST(coalesce(jsonb_agg(${jsonExpression(result, 'r')}), CAST('[]' AS jsonb)) AS text) FROM ${call} AS r`;
  }
  // One value, a row included: called as a value, so a function that returns no row gives SQL NULL, JSON null. (In
  // FROM, it would give one row of NULL columns: an object whose fields are all null.)
  if (!renames(result)) return `SELECT CAST(to_jsonb(${call}) AS text)`;
  return `SELECT CAST(${jsonExpression(result, 'x.v')} AS text) FROM (SELECT ${call} AS v) AS x`;
}

/** The problem with the provided arguments (unknown or missing ones, by their JSON names), or null. */
export function argumentProblem(
  fn: RpcFunction,
  provided: ReadonlySet<string>,
): { code: string; message: string } | null {
  const names = new Set(fn.args.map((arg) => jsonName(arg.name)));
  const unknown = [...provided].filter((name) => !names.has(name)).sort();
  if (unknown.length > 0) {
    return { code: 'unknown_argument', message: `Unknown argument(s): ${unknown.join(', ')}` };
  }
  const missing = fn.args
    .filter((arg) => !arg.hasDefault && !provided.has(jsonName(arg.name)))
    .map((arg) => jsonName(arg.name))
    .sort();
  if (missing.length > 0) {
    return { code: 'missing_argument', message: `Missing argument(s): ${missing.join(', ')}` };
  }
  return null;
}
