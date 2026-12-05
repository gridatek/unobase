/**
 * A position in the event stream (docs/realtime.md, "The stream"): the `(tx, id)` of the last event a client has,
 * in delivery order. Sent to clients as the SSE `id:` `<tx>-<id>-<unix seconds when sent>`; the time tells whether
 * the events after it may have been deleted by the retention cleanup. Same format as Position.java.
 */
export interface Position {
  tx: bigint;
  id: bigint;
}

const FORMAT = /^(\d{1,20})-(\d{1,20})-(\d{1,12})$/;

/** The SSE id of a position, stamped with the current time. */
export function formatPosition(position: Position, nowMs = Date.now()): string {
  return `${position.tx}-${position.id}-${Math.floor(nowMs / 1000)}`;
}

/** A position and the time it was sent (unix seconds), or null if `value` is not a valid position. */
export function parsePosition(value: string | undefined | null): { position: Position; sentAt: number } | null {
  const match = value ? FORMAT.exec(value.trim()) : null;
  if (!match) {
    return null;
  }
  return {
    position: { tx: BigInt(match[1]!), id: BigInt(match[2]!) },
    sentAt: Number(match[3]),
  };
}

/** Negative, zero or positive, like a comparator: `(tx, id)` order. */
export function comparePositions(a: Position, b: Position): number {
  if (a.tx !== b.tx) {
    return a.tx < b.tx ? -1 : 1;
  }
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}
