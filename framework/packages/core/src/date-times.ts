/**
 * A date and time as text, on its way to PostgreSQL, which guesses in silence: without its time zone, it would be in UTC
 * for a `timestamptz`; with one, it would be dropped for a `timestamp` (docs/database/dates.md).
 */

const DATE_TIME = String.raw`\d{4,}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?`;

/** What PostgreSQL's own JSON writes for each, its infinity and BC too, and JavaScript. A day alone is its midnight. */
const RULES: Readonly<Record<string, { text: RegExp; expected: string }>> = {
  timestamptz: {
    text: new RegExp(String.raw`^(?:-?infinity|${DATE_TIME}(?:Z|[+-]\d\d(?::?\d\d){0,2})(?: BC)?)$`, 'i'),
    expected: 'a date and time with its time zone, such as 2026-12-30T09:00Z',
  },
  timestamp: {
    text: new RegExp(String.raw`^(?:-?infinity|(?:${DATE_TIME}|\d{4,}-\d\d-\d\d)(?: BC)?)$`, 'i'),
    expected: 'a date and time without a time zone, such as 2026-12-30T09:00',
  },
};

/** What a text should be for a type (`timestamptz`, `timestamp`), when it isn't; null when it is, or for another type. */
export function expectedDateTime(type: string, text: string): string | null {
  const rule = Object.hasOwn(RULES, type) ? RULES[type]! : null;
  return rule && !rule.text.test(text) ? rule.expected : null;
}
