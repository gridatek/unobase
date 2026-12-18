/**
 * The values JSON can't carry, read as the project's types say (docs/database/types.md): the same in the frontend as in
 * the backend. Dates and times are Temporal values, bigint a number (an error past 2^53), numeric a string (its exact
 * text). Where they are comes from the generated map (`unobase types`: `values`), passed to `createClient({ values })`.
 */

/** Where a value holds what JSON can't carry: a kind, an array's items (`[…]`), an object's fields (`{ … }`). */
export type ValueShape =
  | 'instant'
  | 'dateTime'
  | 'date'
  | 'time'
  | 'duration'
  | 'bigint'
  | 'decimal'
  | readonly [ValueShape]
  | { readonly [field: string]: ValueShape };

/** The generated map: per SQL function (its name) and endpoint (`GET /path/{param}`), its result's shape. */
export interface Values {
  readonly functions: { readonly [name: string]: ValueShape };
  readonly endpoints: { readonly [endpoint: string]: ValueShape };
}

/** A number of the JSON text, with its source: numeric keeps it exactly. */
class SourceNumber {
  readonly value: number;
  readonly source: string;
  constructor(value: number, source: string) {
    this.value = value;
    this.source = source;
  }
}

/** Parses a JSON answer, reading its values as `shape` says. No text (204): undefined. */
export function readJson(text: string, shape?: ValueShape): unknown {
  if (!text) return undefined;
  if (shape === undefined) return JSON.parse(text);
  // Each number's text (JSON.parse's source access), where the browser gives it: numeric keeps every digit.
  const parsed: unknown = JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && context?.source !== undefined ? new SourceNumber(value, context.source) : value,
  );
  return read(parsed, shape);
}

function read(value: unknown, shape: ValueShape | undefined): unknown {
  if (value instanceof SourceNumber) {
    if (shape === 'decimal') return value.source;
    if (shape === 'bigint') return safeNumber(value.source);
    return value.value;
  }
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    const item = Array.isArray(shape) ? (shape as readonly [ValueShape])[0] : undefined;
    return value.map((entry) => read(entry, item));
  }
  if (typeof value === 'object') {
    const fields = typeof shape === 'object' && !Array.isArray(shape) ? (shape as { [field: string]: ValueShape }) : {};
    return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, read(field, fields[name])]));
  }
  if (typeof shape !== 'string') return value;
  if (typeof value === 'number') return shape === 'decimal' ? String(value) : shape === 'bigint' ? safeNumber(String(value)) : value;
  if (typeof value !== 'string') return value;
  switch (shape) {
    case 'instant':
      return temporal(value, (text) => Temporal.Instant.from(text));
    case 'dateTime':
      return temporal(value, (text) => Temporal.PlainDateTime.from(text));
    case 'date':
      return temporal(value, (text) => Temporal.PlainDate.from(text));
    case 'time':
      return temporal(value, (text) => Temporal.PlainTime.from(text));
    case 'duration':
      return duration(value);
    case 'bigint':
      return safeNumber(value);
    default:
      return value;
  }
}

/** A bigint as a number, or an error past 2^53: never a wrong number. */
function safeNumber(text: string): number {
  const n = Number(text);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`${text} is past 2^53: a number can't hold it exactly. Cast it to text in SQL`);
  }
  return n;
}

/**
 * Parses with Temporal, PostgreSQL's years in ISO's form first (`0044-03-15 BC`: `-000043`, `10000`: `+010000`).
 * Infinity has no Temporal value.
 */
function temporal<T>(text: string, from: (iso: string) => T): T {
  if (text === 'infinity' || text === '-infinity') {
    throw new RangeError(`${text}: no Temporal value is infinite. Use NULL, or cast it to text in SQL`);
  }
  const match = /^(\d{4,})(.*?)( BC)?$/.exec(text);
  if (!match) return from(text);
  const year = match[3] ? 1 - Number(match[1]) : Number(match[1]);
  const written =
    year >= 0 && year <= 9999 ? String(year).padStart(4, '0') : `${year < 0 ? '-' : '+'}${String(Math.abs(year)).padStart(6, '0')}`;
  return from(written + match[2]);
}

/** An interval: PostgreSQL signs each part (`P-1DT-2H`), Temporal the whole (`-P1DT2H`); mixed signs none holds. */
function duration(text: string): Temporal.Duration {
  const parts = text.match(/-?\d+(?:\.\d+)?[YMWDHS]/g) ?? [];
  const negative = parts.filter((part) => part.startsWith('-')).length;
  if (negative === 0) return Temporal.Duration.from(text);
  if (negative === parts.length) return Temporal.Duration.from('-' + text.replaceAll('-', ''));
  throw new RangeError(`interval ${text}: its parts have different signs, which no Temporal.Duration holds. Cast it to text in SQL`);
}

/** An endpoint's result shape, by its method and path (`/custom/projects/42?x=1` matches `GET /custom/projects/{id}`). */
export function endpointShape(values: Values | undefined, method: string, path: string): ValueShape | undefined {
  if (!values) return undefined;
  const bare = path.split('?')[0]!;
  for (const [endpoint, shape] of Object.entries(values.endpoints)) {
    const space = endpoint.indexOf(' ');
    if (endpoint.slice(0, space) !== method.toUpperCase()) continue;
    const template = endpoint.slice(space + 1).replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{[^}]+\\?\}/g, '[^/]+');
    if (new RegExp(`^${template}$`).test(bare)) return shape;
  }
  return undefined;
}
