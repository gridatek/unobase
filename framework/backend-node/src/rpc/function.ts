/**
 * An exposed SQL function (from the `public` schema), as read from the PostgreSQL catalog (RpcFunction.java).
 */
export interface RpcFunction {
  name: string;
  /** `RETURNS SETOF …` or `RETURNS TABLE (…)`. */
  returnsSet: boolean;
  /** `pg_type.typtype` of the return type: `c` composite (row), `b` base, `p` pseudo… */
  returnKind: string;
  /** For example `integer`, `private.projects`, `void`. */
  returnType: string;
  /** Input arguments, in order. */
  args: RpcArg[];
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
 * The SQL call, e.g. `public."create_project"("project_name" => CAST(… AS text))`. Values are read from the JSON body.
 * Only provided arguments are passed, so SQL defaults apply to the others.
 */
export function callSql(fn: RpcFunction, provided: ReadonlySet<string>): string {
  const params = fn.args
    .filter((arg) => provided.has(arg.name))
    .map((arg) => `${ident(arg.name)} => ${valueExpression(arg)}`)
    .join(', ');
  return `public.${ident(fn.name)}(${params})`;
}

function valueExpression(arg: RpcArg): string {
  const key = literal(arg.name);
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
  if (fn.returnsSet) {
    return `SELECT CAST(coalesce(jsonb_agg(to_jsonb(r)), CAST('[]' AS jsonb)) AS text) FROM ${call} AS r`;
  }
  // One value, a row included: called as a value, so a function that returns no row gives SQL NULL, JSON null. (In
  // FROM, it would give one row of NULL columns: an object whose fields are all null.)
  return `SELECT CAST(to_jsonb(${call}) AS text)`;
}

/** The problem with the provided arguments (unknown or missing ones), like RpcController.java, or null. */
export function argumentProblem(
  fn: RpcFunction,
  provided: ReadonlySet<string>,
): { code: string; message: string } | null {
  const names = new Set(fn.args.map((arg) => arg.name));
  const unknown = [...provided].filter((name) => !names.has(name)).sort();
  if (unknown.length > 0) {
    return { code: 'unknown_argument', message: `Unknown argument(s): ${unknown.join(', ')}` };
  }
  const missing = fn.args
    .filter((arg) => !arg.hasDefault && !provided.has(arg.name))
    .map((arg) => arg.name)
    .sort();
  if (missing.length > 0) {
    return { code: 'missing_argument', message: `Missing argument(s): ${missing.join(', ')}` };
  }
  return null;
}
