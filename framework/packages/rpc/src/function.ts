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
  hasDefault: boolean;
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
