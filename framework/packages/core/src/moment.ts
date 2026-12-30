/** A date and time as text, on its way to a `timestamptz` (docs/database/dates.md). */

/** What PostgreSQL's JSON and `toISOString()` write: a date and a time, then `Z` or an offset. And its infinity and BC. */
const MOMENT = /^(?:-?infinity|\d{4,}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d(?::?\d\d){0,2})(?: BC)?)$/i;

/** Whether it says which moment it is: without its time zone, PostgreSQL would take it for UTC. */
export const isMoment = (text: string): boolean => MOMENT.test(text);

export const MOMENT_EXPECTED = 'a date and time with its time zone, such as 2026-12-30T09:00Z';
