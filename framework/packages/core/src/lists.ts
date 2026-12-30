/** The lists that stop at 100 rows and say where the older ones start: my files (storage), the admin's jobs and files. */
import { ApiError } from './errors.ts';

/** How many rows a list answers at most: the newest, then the older ones (`before`). Read one more, for `older`. */
export const LIST_LIMIT = 100;

/** What to ask for next (`before`), when a list has more rows than it answers: its last one's place. */
export function older<T>(rows: readonly T[], place: (row: T) => string): string | null {
  return rows.length > LIST_LIMIT ? place(rows[LIST_LIMIT - 1]!) : null;
}

export const invalidBefore = () => ApiError.badRequest('invalid_before', "before must be a list's older, as it is");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A file's place in a list: two files may have one time. In UTC: in an address, a `+02:00` would lose its `+`. */
export const filePlace = ({ createdAt, id }: { createdAt: string; id: string }) => `${createdAt}_${id}`;

/** The time and the id of filePlace, from a call's `before`; both null without one: from the newest. */
export function readFilePlace(before: string | undefined): [at: string, id: string] | [at: null, id: null] {
  if (!before) return [null, null];
  const [at = '', id = '', ...more] = before.split('_');
  if (!isTime(at) || !UUID.test(id) || more.length > 0) throw invalidBefore();
  return [at, id];
}

/** A time that PostgreSQL reads. JavaScript takes February 30 for March 2: written again, it isn't the same. */
function isTime(text: string): boolean {
  const time = /^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/.test(text) ? new Date(text) : null;
  return time !== null && !Number.isNaN(time.getTime()) && time.toISOString().slice(0, 19) === text.slice(0, 19);
}
