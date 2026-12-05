package dev.unobase.starter.realtime;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A position in the event stream (docs/realtime.md, "The stream"): the {@code (tx, id)} of the last event a client
 * has, in delivery order. Sent to clients as the SSE {@code id:} {@code <tx>-<id>-<unix seconds when sent>}; the time
 * tells whether the events after it may have been deleted by the retention cleanup. Same format as position.ts.
 *
 * <p>{@code tx} is a PostgreSQL {@code xid8} (unsigned 64 bits), compared unsigned.
 */
public record Position(long tx, long id) implements Comparable<Position> {

    private static final Pattern FORMAT = Pattern.compile("^(\\d{1,20})-(\\d{1,20})-(\\d{1,12})$");

    /** A position read from a client, and when it was sent (unix seconds). */
    public record Sent(Position position, long sentAt) {
    }

    /** The SSE id of this position, stamped with the given time. */
    public String format(long nowMillis) {
        return Long.toUnsignedString(tx) + "-" + id + "-" + Math.floorDiv(nowMillis, 1000);
    }

    /** The position in {@code value}, or null if it is not a valid position. */
    public static Sent parse(String value) {
        if (value == null) {
            return null;
        }
        Matcher match = FORMAT.matcher(value.trim());
        if (!match.matches()) {
            return null;
        }
        try {
            return new Sent(new Position(Long.parseUnsignedLong(match.group(1)), Long.parseLong(match.group(2))),
                    Long.parseLong(match.group(3)));
        } catch (NumberFormatException e) {
            return null; // out of range
        }
    }

    @Override
    public int compareTo(Position other) {
        int byTx = Long.compareUnsigned(tx, other.tx);
        return byTx != 0 ? byTx : Long.compare(id, other.id);
    }

    /** The {@code tx} as PostgreSQL text, for {@code CAST(? AS xid8)}. */
    String txText() {
        return Long.toUnsignedString(tx);
    }
}
