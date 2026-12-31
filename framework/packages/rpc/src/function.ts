import { expectedDateTime, isRateLimit, type RateLimit } from '@unobase/core/internal';
import { BODY_SIZE_KB, isBodySizeKb } from '@unobase/core/settings';

/**
 * An exposed SQL function (from the `fn` schema), as read from the PostgreSQL catalog.
 */
export interface RpcFunction {
  name: string;
  /** `RETURNS SETOF …` or `RETURNS TABLE (…)`. */
  returnsSet: boolean;
  /** The column of a `RETURNS TABLE (…)` that has only one: rows of it, which PostgreSQL gives as values. */
  onlyColumn?: string;
  /** For example `integer`, `public.projects`, `void`. */
  returnType: string;
  /** Input arguments, in order. */
  args: RpcArg[];
  /** The HTTP methods it answers (`@method` in its comment), the main one first. Not given: POST. */
  methods?: readonly RpcMethod[];
  /** Visitors may call it, without a login (`@public` in its comment). Not given: it needs one. */
  public?: boolean;
  /** The largest body it takes (`@max-body-size-kb` in its comment). Not given: `apps.<name>.max-body-size-kb`. */
  maxBodySizeKb?: number;
  /** How many calls a user or a visitor may make (`@rate-limit` in its comment). Not given: any number. */
  rateLimit?: RateLimit;
}

export interface RpcArg {
  name: string;
  /** As SQL writes it: `integer`, `text[]`, `public.sale`. */
  type: string;
  value: ValueType;
  hasDefault: boolean;
}

/** What a type is made of, a domain being the type under it: which JSON it takes, and whether a query string holds it. */
export interface ValueType {
  /** `text`, `jsonb`, `uuid`… */
  name: string;
  /** PostgreSQL's category of the type (`pg_type.typcategory`): S text, N number, B boolean… */
  category: string;
  /** A list's elements. */
  element?: ValueType;
  /** A composite type's fields. */
  fields?: ReadonlyMap<string, ValueType>;
}

/** The methods a function can answer (docs/get-started/backend.md, "Endpoints"). */
export const RPC_METHODS = ['GET', 'QUERY', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type RpcMethod = (typeof RPC_METHODS)[number];

/** Safe methods: they only read, so the function must not change data. */
const READING = new Set<RpcMethod>(['GET', 'QUERY']);

/** Types a query string carries (GET): text, numbers, booleans, dates, times, enums, and uuid; arrays of them. */
const QUERY_STRING_CATEGORIES = new Set(['S', 'N', 'B', 'D', 'T', 'E']);

/**
 * The methods a function answers, from the `@method` hint of its comment, on a line of its own (`@method get, query`),
 * once: the first is its main one. No hint, or one that isn't written so: POST. GET and QUERY only read, so they need a
 * STABLE or IMMUTABLE function (`volatility`: `pg_proc.provolatile`, i, s or v); GET takes its arguments from the query
 * string, so simple types only. What can't be answered is left out, with the reason.
 */
export function methodsOf(fn: { comment: string | null; volatility: string; args: readonly RpcArg[] }): {
  methods: RpcMethod[];
  problems: string[];
} {
  const lines = (fn.comment ?? '').split(/\r?\n/).filter((line) => /^[ \t]*@method/.test(line));
  if (lines.length === 0) return { methods: ['POST'], problems: [] };
  if (lines.length > 1) {
    const problem = `@method is written ${lines.length} times: keep one; until then, the function answers POST`;
    return { methods: ['POST'], problems: [problem] };
  }
  const words = /^@method[ \t]+(\S.*)$/.exec(lines[0]!)?.[1];
  if (words === undefined) {
    const problem =
      `"${lines[0]}" is not the hint: write @method and its methods (@method get, post), at the start of its line; ` +
      'the function answers POST';
    return { methods: ['POST'], problems: [problem] };
  }
  const methods: RpcMethod[] = [];
  const problems: string[] = [];
  for (const word of words.split(/[\s,]+/).filter(Boolean)) {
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
    const complex = method === 'GET' ? fn.args.find((arg) => !inQueryString(arg.value)) : undefined;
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
    return { problem: `@max-body-size-kb is written ${lines.length} times: keep one; until then, the function keeps apps.<name>.max-body-size-kb` };
  }
  if (isBodySizeKb(size)) return { maxBodySizeKb: size };
  const { minimum, maximum } = BODY_SIZE_KB;
  return {
    problem:
      `"${lines[0]}" is not the hint: write @max-body-size-kb and a number of KB ` +
      `(${minimum} to ${maximum}), alone on one line; the function keeps apps.<name>.max-body-size-kb`,
  };
}

/**
 * How many calls a user or a visitor may make: the `@rate-limit 5/minute` hint of its comment, alone on a line, once. One
 * that isn't written so is a `problem`: the function would have no limit, and nobody would know.
 */
export function rateLimitOf(comment: string | null): { rateLimit?: RateLimit; problem?: string } {
  const lines = (comment ?? '').split(/\r?\n/).filter((line) => /^[ \t]*@rate[-_]?limit/i.test(line));
  if (lines.length === 0) return {};
  const [, max, per] = /^@rate-limit[ \t]+(\d+)\/(\w+)[ \t]*$/.exec(lines[0]!) ?? [];
  if (lines.length === 1 && per !== undefined && isRateLimit(Number(max), per)) {
    return { rateLimit: { max: Number(max), per: per as RateLimit['per'] } };
  }
  return { problem: "its limit isn't one: write @rate-limit 5/minute (second, minute, hour or day), once, alone on its line" };
}

/** Whether a query string can carry the value: a simple type, or a list of one. */
function inQueryString(type: ValueType): boolean {
  const { name, category, element } = type;
  return element ? !element.fields && inQueryString(element) : QUERY_STRING_CATEGORIES.has(category) || name === 'uuid';
}

/** A list may hold lists, as deep as PostgreSQL's arrays go. */
const MAX_DIMENSIONS = 6;

/**
 * What is wrong with a value for its type, after its name (` must be string`, `.0.quantity must be number`), or null: its
 * JSON type only (docs/database/types.md), and whether a date and time has a time zone. PostgreSQL reads the value itself. A text is right for every type but a list
 * and a row: numbers past what JavaScript holds, a query string's values.
 */
function valueProblem(type: ValueType, value: unknown, dimension = 1): string | null {
  // null is NULL.
  if (value === null || isJson(type)) return null;
  if (type.element) {
    if (!Array.isArray(value)) return ' must be array';
    // The first item says whether they are lists, as for PostgreSQL.
    const nested = Array.isArray(value[0]) && dimension < MAX_DIMENSIONS && !isJson(type.element);
    for (const [index, item] of value.entries()) {
      const problem = nested ? valueProblem(type, item, dimension + 1) : valueProblem(type.element, item);
      if (problem) return `.${index}${problem}`;
    }
    return null;
  }
  if (type.fields) {
    if (typeof value !== 'object' || Array.isArray(value)) return ' must be object';
    for (const [name, item] of Object.entries(value)) {
      const field = type.fields.get(name);
      const problem = field ? valueProblem(field, item) : ' is unknown';
      if (problem) return `.${name}${problem}`;
    }
    return null;
  }
  const takes = { N: 'number', B: 'boolean' }[type.category] ?? 'string';
  if (typeof value !== 'string') return typeof value === takes ? null : ` must be ${takes}`;
  const expected = expectedDateTime(type.name, value);
  return expected && ` must be ${expected}`;
}

/** Quotes an identifier: `my"name` becomes `"my""name"`. */
function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function isVoid(fn: RpcFunction): boolean {
  return !fn.returnsSet && fn.returnType === 'void';
}

/** The JSON body as columns, one per argument, of its type: PostgreSQL's own conversion. JSON null is NULL. */
function argumentsSql(args: readonly RpcArg[]): string {
  // The body is the only parameter: a text first, so that postgres.js sends it as it is.
  return `jsonb_to_record(CAST(CAST($1 AS text) AS jsonb)) AS args(${args.map((arg) => `${ident(arg.name)} ${arg.type}`).join(', ')})`;
}

const isJson = (type: ValueType): boolean => type.name === 'json' || type.name === 'jsonb';

/** A list of any JSON (`jsonb[]`), or a type with one in it. */
const hasJsonList = ({ element, fields }: ValueType): boolean =>
  element ? isJson(element) || hasJsonList(element) : [...(fields?.values() ?? [])].some(hasJsonList);

/** JSON as it was written, its numbers too: not in TypeScript's library yet. */
const { parse, rawJSON } = JSON as unknown as {
  parse(text: string, reviver: (name: string, value: unknown, context: { source: string }) => unknown): Record<string, unknown>;
  rawJSON(text: string): unknown;
};

/**
 * The body PostgreSQL gets: the one sent, but for the lists of any JSON, each as PostgreSQL's own text (`{"1","[2]"}`). As
 * JSON, a list among their elements would be another dimension.
 */
export function bodyFor(fn: RpcFunction, json: string): string {
  const args = fn.args.filter((arg) => hasJsonList(arg.value));
  if (args.length === 0) return json;
  const given = parse(json, (_name, value, { source }) => (typeof value === 'number' ? rawJSON(source) : value));
  for (const { name, value } of args) {
    if (Object.hasOwn(given, name)) given[name] = listsAsText(value, given[name]);
  }
  return JSON.stringify(given);
}

function listsAsText(type: ValueType, value: unknown): unknown {
  if (value === null || !hasJsonList(type)) return value;
  const { element, fields } = type;
  if (fields) {
    return Object.fromEntries(Object.entries(value as object).map(([name, item]) => [name, listsAsText(fields.get(name)!, item)]));
  }
  if (isJson(element!)) {
    // Twice: the element's JSON, then quoted, with its `"` and `\` escaped as in PostgreSQL's lists.
    const texts = (value as unknown[]).map((item) => (item === null ? 'NULL' : JSON.stringify(JSON.stringify(item))));
    return `{${texts.join(',')}}`;
  }
  return (value as unknown[]).map((item) => listsAsText(Array.isArray(item) ? type : element!, item));
}

/**
 * The call, e.g. `fn."create_project"("project_name" => args."project_name")`: one row, one column, the result as JSON
 * text (nothing useful for void functions). Only the arguments given are passed, so SQL defaults apply to the others.
 */
export function querySql(fn: RpcFunction, given: ReadonlySet<string>): string {
  const args = fn.args.filter((arg) => given.has(arg.name));
  const call = `fn.${ident(fn.name)}(${args.map((arg) => `${ident(arg.name)} => args.${ident(arg.name)}`).join(', ')})`;
  const from = args.length > 0 ? [argumentsSql(args)] : [];
  if (fn.returnsSet) {
    const rows = `${fn.onlyColumn === undefined ? call : `LATERAL (SELECT ${call} AS ${ident(fn.onlyColumn)})`} AS "the row"`;
    // `.*`: the row, even with a column of that name.
    return `SELECT CAST(coalesce(jsonb_agg(to_jsonb("the row".*)), CAST('[]' AS jsonb)) AS text) FROM ${[...from, rows].join(', ')}`;
  }
  // One value, a row included: called as a value, so a function that returns no row gives SQL NULL, JSON null. (In
  // FROM, it would give one row of NULL columns: an object whose fields are all null.)
  const value = isVoid(fn) ? call : `CAST(to_jsonb(${call}) AS text)`;
  return `SELECT ${value}${from.length > 0 ? ` FROM ${from[0]}` : ''}`;
}

/** Reads one argument only: fails as the call does, when it's the one PostgreSQL can't read. */
export function readingSql(arg: RpcArg): string {
  return `SELECT args.${ident(arg.name)} FROM ${argumentsSql([arg])}`;
}

/** The problem with the arguments given: an unknown one, a missing one, one of another JSON type; or null. */
export function argumentProblem(fn: RpcFunction, given: Readonly<Record<string, unknown>>): { code: string; message: string } | null {
  const names = new Set(fn.args.map((arg) => arg.name));
  const unknown = Object.keys(given).filter((name) => !names.has(name)).sort();
  if (unknown.length > 0) {
    return { code: 'unknown_argument', message: `Unknown argument(s): ${unknown.join(', ')}` };
  }
  const missing = fn.args
    .filter((arg) => !arg.hasDefault && !Object.hasOwn(given, arg.name))
    .map((arg) => arg.name)
    .sort();
  if (missing.length > 0) {
    return { code: 'missing_argument', message: `Missing argument(s): ${missing.join(', ')}` };
  }
  for (const arg of fn.args) {
    const problem = Object.hasOwn(given, arg.name) ? valueProblem(arg.value, given[arg.name]) : null;
    if (problem) return { code: 'invalid_input', message: arg.name + problem };
  }
  return null;
}
