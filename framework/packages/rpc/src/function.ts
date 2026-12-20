import { BODY_SIZE_KB, isBodySizeKb } from '@unobase/core/settings';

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
  /** Visitors may call it, without a login (`@public` in its comment). Not given: it needs one. */
  public?: boolean;
  /** The largest body it takes (`@max-body-size-kb` in its comment). Not given: `backend.max-body-size-kb`. */
  maxBodySizeKb?: number;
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

/**
 * Whether visitors may call a function: the `@public` hint of its comment, alone on a line. A line that starts with it
 * but isn't it (`@public soon`, or spaces before) opens nothing: `problem` says so.
 */
export function publicOf(comment: string | null): { public: boolean; problem?: string } {
  const lines = (comment ?? '').split(/\r?\n/);
  if (lines.some((line) => /^@public[ \t]*$/.test(line))) return { public: true };
  const almost = lines.find((line) => /^[ \t]*@public(?![\w-])/.test(line));
  if (almost === undefined) return { public: false };
  return {
    public: false,
    problem: `"${almost}" is not the hint: write @public alone, at the start of its line; the function still needs a login`,
  };
}

/**
 * A function's own limit for its body: the `@max-body-size-kb 10240` hint of its comment, alone on a line, once.
 * Anything else changes nothing: `problem` says so.
 */
export function bodySizeOf(comment: string | null): { maxBodySizeKb?: number; problem?: string } {
  const lines = (comment ?? '').split(/\r?\n/).filter((line) => /^[ \t]*@max-body/.test(line));
  if (lines.length === 0) return {};
  const size = Number(/^@max-body-size-kb[ \t]+(\d+)[ \t]*$/.exec(lines[0]!)?.[1]);
  if (lines.length > 1) {
    return { problem: `@max-body-size-kb is written ${lines.length} times: keep one; until then, the function keeps backend.max-body-size-kb` };
  }
  if (isBodySizeKb(size)) return { maxBodySizeKb: size };
  const { minimum, maximum } = BODY_SIZE_KB;
  return {
    problem:
      `"${lines[0]}" is not the hint: write @max-body-size-kb and a number of KB ` +
      `(${minimum} to ${maximum}), alone on one line; the function keeps backend.max-body-size-kb`,
  };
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

/** The problem with the provided arguments (unknown or missing ones), or null. */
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
