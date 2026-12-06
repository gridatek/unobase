package dev.unobase.starter.realtime;

import java.sql.SQLException;
import java.util.UUID;
import java.util.regex.Pattern;

import dev.unobase.starter.db.UnobaseDb;

/** Channel rules shared by the SSE stream and the WebSocket (channels.ts), docs/realtime.md, "Channels". */
public final class Channels {

    /** Same rule as {@code ub_realtime.publish()} (R__…_realtime_publish.sql). */
    private static final Pattern CHANNEL = Pattern.compile("^[A-Za-z0-9_-]+(:[A-Za-z0-9_.-]+)*$");
    /** Same rule as event names in {@code ub_realtime.publish()}. */
    private static final Pattern EVENT = Pattern.compile("^[A-Za-z][A-Za-z0-9_.-]{0,99}$");
    /** Channels per SSE stream, and per WebSocket. */
    public static final int MAX_CHANNELS = 20;
    /** Largest payload, in bytes of JSON (the same as {@code ub_realtime.publish()}). */
    public static final int MAX_PAYLOAD_BYTES = 4096;

    private Channels() {
    }

    public static boolean isValidChannel(String name) {
        return name != null && name.length() <= 200 && CHANNEL.matcher(name).matches();
    }

    public static boolean isValidEvent(String name) {
        return name != null && EVENT.matcher(name).matches();
    }

    /** The stored name of a channel: {@code user} is the user's own, {@code user:<id>}. */
    public static String stored(String name, UUID userId) {
        return name.equals("user") ? "user:" + userId : name;
    }

    /**
     * Whether the user may subscribe to (or join) a channel: {@code user} always, {@code user:<id>} never (only
     * through {@code user}), others when {@code private.realtime_authorize(channel)}, run as the user, returns true.
     */
    public static boolean mayUse(UnobaseDb db, UUID userId, String name) {
        if (name.equals("user")) {
            return true;
        }
        if (name.startsWith("user:")) {
            return false;
        }
        try {
            Boolean ok = db.asUser(userId, jdbc -> jdbc.sql("SELECT private.realtime_authorize(?)")
                    .param(name).query(Boolean.class).optional().orElse(null));
            return Boolean.TRUE.equals(ok);
        } catch (RuntimeException e) {
            // No private.realtime_authorize (the project's hook, docs/realtime.md): only `user` is allowed.
            String state = sqlState(e);
            if ("42883".equals(state) || "3F000".equals(state)) {
                return false;
            }
            throw e;
        }
    }

    private static String sqlState(Throwable t) {
        while (t != null) {
            if (t instanceof SQLException sql) {
                return sql.getSQLState();
            }
            t = t.getCause();
        }
        return null;
    }
}
