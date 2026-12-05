package dev.unobase.starter.realtime;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

import javax.sql.DataSource;

import dev.unobase.starter.db.UnobaseDb;
import org.postgresql.PGConnection;
import org.postgresql.PGNotification;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.SmartLifecycle;
import org.springframework.jdbc.core.simple.JdbcClient;

/**
 * Delivers stored events to the SSE streams of this backend instance (hub.ts), docs/realtime.md:
 *
 * <ul>
 *   <li>one dedicated {@code LISTEN} connection, woken by {@code ub_realtime.publish()} at commit, plus a check every
 *       second;</li>
 *   <li>events read in {@code (tx, id)} order from finished transactions only ({@code tx} below the snapshot's
 *       {@code xmin}), so none is skipped, even one committed late by a slow transaction;</li>
 *   <li>each subscriber first replays from its own position (resume), with live events buffered meanwhile, then gets
 *       live events after its position: never twice, never out of order;</li>
 *   <li>deletes events older than the retention, every hour.</li>
 * </ul>
 */
public class RealtimeHub implements SmartLifecycle {

    /** The notification {@code ub_realtime.publish()} sends at commit to wake the backends (it carries no data). */
    public static final String WAKE_CHANNEL = "unobase_realtime";
    /** The notification that relays live channel broadcasts between instances (it carries the message). */
    public static final String LIVE_CHANNEL = "unobase_realtime_live";
    static final int BATCH = 500;
    private static final long POLL_MILLIS = 1000;
    private static final long CLEANUP_MILLIS = 60 * 60 * 1000;

    private static final Logger log = LoggerFactory.getLogger(RealtimeHub.class);

    /** A stored event, as read from {@code ub_realtime.events}; {@code payload} is JSON text. */
    public record Event(Position position, String channel, String event, String payload) {
    }

    /** One SSE stream. Created by {@link RealtimeController}. */
    public interface Subscriber {
        /** Stored channel names ({@code user:<id>}, {@code project:42}). */
        Set<String> channels();

        /** The SHA-256 of the session token, to close the stream on logout. */
        String tokenHash();

        /** Called in delivery order, once per event after the subscriber's position. Must not block. */
        void deliver(Event event);

        /** Ends the stream (the client reconnects, and gets 401 or 403 if it lost access). */
        void close();
    }

    private static final class Registration {
        final Subscriber subscriber;
        /** The last event sent (or the start position): later events only. */
        Position position;
        /** While the subscriber replays from the database, live events wait here. */
        List<Event> buffer = new ArrayList<>();

        Registration(Subscriber subscriber) {
            this.subscriber = subscriber;
        }

        synchronized void offer(Event event) {
            if (buffer != null) {
                buffer.add(event);
                return;
            }
            if (position != null && event.position().compareTo(position) <= 0) {
                return; // already sent (replay)
            }
            position = event.position();
            subscriber.deliver(event);
        }

        /** Ends the replay: sends the buffered events after it, then live events. */
        synchronized Position goLive(Position replayedUpTo) {
            List<Event> buffered = buffer;
            buffer = null;
            position = replayedUpTo;
            for (Event event : buffered) {
                offer(event);
            }
            return position;
        }
    }

    private final UnobaseDb db;
    private final DataSource dataSource;
    private final int retentionHours;
    private final Map<Subscriber, Registration> registrations = new ConcurrentHashMap<>();
    private final Map<String, Set<Registration>> byChannel = new ConcurrentHashMap<>();
    /** The last event read (or {@code (xmin, 0)} when there were no subscribers). Listener thread only. */
    private Position position = new Position(0, 0);
    private volatile boolean running;
    private volatile boolean enabled;
    private Thread listener;
    private volatile Consumer<String> liveListener = text -> { };

    public RealtimeHub(UnobaseDb db, DataSource dataSource, int retentionHours) {
        this.db = db;
        this.dataSource = dataSource;
        this.retentionHours = retentionHours;
    }

    /** Receives the live channel broadcasts relayed by other instances (NOTIFY {@link #LIVE_CHANNEL}). */
    public void onLive(Consumer<String> listener) {
        this.liveListener = listener;
    }

    /** False when the database has no {@code ub_realtime.events} table (no realtime migration): 404 on the route. */
    public boolean isEnabled() {
        return enabled;
    }

    @Override
    public void start() {
        Boolean found = db.asSystem(jdbc -> jdbc.sql("SELECT to_regclass('ub_realtime.events') IS NOT NULL")
                .query(Boolean.class).single());
        running = true;
        if (Boolean.TRUE.equals(found)) {
            position = new Position(xmin(), 0);
            enabled = true;
        } else {
            log.warn("Unobase: realtime events are off: no ub_realtime.events table (see docs/realtime.md)");
        }
        // Also without events: it relays live channel broadcasts between instances.
        listener = Thread.ofPlatform().name("unobase-realtime").daemon().start(this::listen);
    }

    @Override
    public void stop() {
        running = false;
        for (Registration registration : List.copyOf(registrations.values())) {
            registration.subscriber.close();
        }
        if (listener != null) {
            listener.interrupt();
            try {
                listener.join(5000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            listener = null;
        }
    }

    @Override
    public boolean isRunning() {
        return running;
    }

    /**
     * Adds a stream. Replays the events after {@code from} (a client's {@code Last-Event-ID}), or starts from now when
     * {@code from} is null, then delivers live events. Returns the position the subscriber is at once caught up.
     */
    public Position subscribe(Subscriber subscriber, Position from) {
        Registration registration = new Registration(subscriber);
        registrations.put(subscriber, registration);
        for (String channel : subscriber.channels()) {
            byChannel.computeIfAbsent(channel, c -> ConcurrentHashMap.newKeySet()).add(registration);
        }
        try {
            Position replayed;
            if (from == null) {
                // Everything not finished now is still to come, and will be read by the hub.
                replayed = new Position(xmin(), 0);
            } else {
                replayed = from;
                String channels = String.join(",", subscriber.channels());
                for (;;) {
                    List<Event> events = read(replayed, channels);
                    for (Event event : events) {
                        subscriber.deliver(event);
                        replayed = event.position();
                    }
                    if (events.size() < BATCH) {
                        break;
                    }
                }
            }
            return registration.goLive(replayed);
        } catch (RuntimeException e) {
            unsubscribe(subscriber);
            throw e;
        }
    }

    public void unsubscribe(Subscriber subscriber) {
        Registration registration = registrations.remove(subscriber);
        if (registration == null) {
            return;
        }
        for (String channel : subscriber.channels()) {
            byChannel.computeIfPresent(channel, (c, set) -> {
                set.remove(registration);
                return set.isEmpty() ? null : set;
            });
        }
    }

    /** Closes the streams of a session (logout through this instance; other instances notice within 30 seconds). */
    public void closeSession(String tokenHash) {
        for (Registration registration : List.copyOf(registrations.values())) {
            if (registration.subscriber.tokenHash().equals(tokenHash)) {
                registration.subscriber.close();
            }
        }
    }

    /** Deletes events older than the retention (plus one hour of margin, docs/realtime.md). Returns how many. */
    public int cleanup() {
        return db.asSystem(jdbc -> jdbc.sql(
                        "DELETE FROM ub_realtime.events WHERE created_at < now() - make_interval(hours => :hours)")
                .param("hours", retentionHours + 1)
                .update());
    }

    /** The oldest transaction still running: every transaction below it is finished. */
    long xmin() {
        String xmin = db.asSystem(jdbc -> jdbc.sql(
                        "SELECT CAST(pg_snapshot_xmin(pg_current_snapshot()) AS text)")
                .query(String.class).single());
        return Long.parseUnsignedLong(xmin);
    }

    /** The listener thread: waits for a NOTIFY at most a second, then reads; reconnects when the connection drops. */
    private void listen() {
        long lastCleanup = System.currentTimeMillis();
        long lastRead = 0;
        boolean catchUp = true;
        Connection connection = null;
        while (running) {
            try {
                if (connection == null) {
                    connection = dataSource.getConnection();
                    connection.setAutoCommit(true);
                    try (Statement statement = connection.createStatement()) {
                        statement.execute("LISTEN " + WAKE_CHANNEL);
                        statement.execute("LISTEN " + LIVE_CHANNEL);
                    }
                    catchUp = true;
                }
                PGNotification[] notifications = connection.unwrap(PGConnection.class)
                        .getNotifications((int) POLL_MILLIS);
                if (!running) {
                    break;
                }
                boolean woken = catchUp;
                if (notifications != null) {
                    for (PGNotification notification : notifications) {
                        if (LIVE_CHANNEL.equals(notification.getName())) {
                            liveListener.accept(notification.getParameter());
                        } else {
                            woken = true;
                        }
                    }
                }
                // Read when woken, and at least every second (catches up after a reconnect, and after a slow
                // transaction ends); live broadcasts alone don't cause reads.
                if (enabled && (woken || System.currentTimeMillis() - lastRead >= POLL_MILLIS)) {
                    lastRead = System.currentTimeMillis();
                    catchUp = false;
                    readNew();
                }
                if (enabled && System.currentTimeMillis() - lastCleanup > CLEANUP_MILLIS) {
                    lastCleanup = System.currentTimeMillis();
                    cleanup();
                }
            } catch (SQLException | RuntimeException e) {
                if (!running) {
                    break;
                }
                log.warn("Unobase: realtime: {}", e.toString());
                connection = closeQuietly(connection);
                try {
                    Thread.sleep(POLL_MILLIS);
                } catch (InterruptedException interrupted) {
                    break;
                }
            }
        }
        closeQuietly(connection);
    }

    /** Reads new events and offers them to the subscribers of their channel. Listener thread only. */
    void readNew() {
        if (registrations.isEmpty()) {
            // Nobody to deliver to: skip what is already finished. A new subscriber starts at or after this position.
            long xmin = xmin();
            if (Long.compareUnsigned(xmin, position.tx()) > 0) {
                position = new Position(xmin, 0);
            }
            return;
        }
        for (;;) {
            List<Event> events = read(position, null);
            for (Event event : events) {
                position = event.position();
                for (Registration registration : byChannel.getOrDefault(event.channel(), Set.of())) {
                    registration.offer(event);
                }
            }
            if (events.size() < BATCH) {
                return;
            }
        }
    }

    /** Events after {@code after}, from finished transactions only, in delivery order; optionally some channels. */
    private List<Event> read(Position after, String channels) {
        return db.asSystem(jdbc -> {
            JdbcClient.StatementSpec spec = jdbc.sql("""
                            SELECT CAST(tx AS text) AS tx, id, channel, event, CAST(payload AS text) AS payload
                            FROM ub_realtime.events
                            WHERE (tx, id) > (CAST(:tx AS xid8), CAST(:id AS bigint))
                              AND tx < pg_snapshot_xmin(pg_current_snapshot())
                            """ + (channels == null ? "" : "  AND channel = ANY(string_to_array(:channels, ','))\n") + """
                            ORDER BY tx, id
                            LIMIT :limit
                            """)
                    .param("tx", after.txText())
                    .param("id", after.id())
                    .param("limit", BATCH);
            if (channels != null) {
                spec = spec.param("channels", channels); // channel names never contain commas
            }
            return spec.query((rs, i) -> new Event(
                    new Position(Long.parseUnsignedLong(rs.getString("tx")), rs.getLong("id")),
                    rs.getString("channel"), rs.getString("event"), rs.getString("payload"))).list();
        });
    }

    private static Connection closeQuietly(Connection connection) {
        if (connection != null) {
            try (Statement statement = connection.createStatement()) {
                statement.execute("UNLISTEN *"); // it goes back to the pool
            } catch (SQLException ignored) {
                // broken connection
            }
            try {
                connection.close();
            } catch (SQLException ignored) {
                // nothing to do
            }
        }
        return null;
    }
}
