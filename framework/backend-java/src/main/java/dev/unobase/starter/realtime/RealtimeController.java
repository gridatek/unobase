package dev.unobase.starter.realtime;

import java.io.IOException;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import dev.unobase.starter.UnobaseProperties;
import dev.unobase.starter.auth.AuthService;
import dev.unobase.starter.auth.SessionTokens;
import dev.unobase.starter.db.CurrentUser;
import dev.unobase.starter.db.UnobaseDb;
import dev.unobase.starter.web.ApiException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.json.JsonMapper;

/**
 * {@code GET /realtime/events} (routes.ts): stored events over Server-Sent Events, docs/realtime.md.
 * Login required; {@code ?channels=user,project:42} (default {@code user}); {@code Last-Event-ID} resumes.
 *
 * <p>Each stream has its own virtual thread that writes to the client, so a slow client never holds up the hub.
 */
@RestController
public class RealtimeController {

    /** Same rule as {@code realtime.publish()} (R__…_realtime_publish.sql). */
    private static final Pattern CHANNEL = Pattern.compile("^[A-Za-z0-9_-]+(:[A-Za-z0-9_.-]+)*$");
    private static final int MAX_CHANNELS = 20;
    static final long HEARTBEAT_MILLIS = 25_000;
    static final long CHECK_MILLIS = 30_000;
    /** A client this many events behind is disconnected; it resumes from its last position. */
    private static final int MAX_PENDING = 1000;
    private static final Object CLOSE = new Object();

    private static final Logger log = LoggerFactory.getLogger(RealtimeController.class);
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final RealtimeHub hub;
    private final UnobaseDb db;
    private final AuthService authService;
    private final UnobaseProperties properties;

    public RealtimeController(RealtimeHub hub, UnobaseDb db, AuthService authService, UnobaseProperties properties) {
        this.hub = hub;
        this.db = db;
        this.authService = authService;
        this.properties = properties;
    }

    @GetMapping(path = "/realtime/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter events(@RequestParam(required = false) String channels,
                             @RequestHeader(value = "Last-Event-ID", required = false) String lastEventId,
                             HttpServletRequest request, HttpServletResponse response) {
        CurrentUser user = CurrentUser.get()
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Not logged in"));
        if (!hub.isEnabled()) {
            throw ApiException.notFound("Realtime is not set up: the database has no realtime schema");
        }
        String token = SessionTokens.read(request, properties.getAuth().getCookieName());
        List<String> names = parseChannels(channels);
        // Stored names → client names (as sent back in each event).
        Map<String, String> stored = new LinkedHashMap<>();
        for (String name : names) {
            stored.put(name.equals("user") ? "user:" + user.id() : name, name);
        }
        if (!authorized(user.id(), names)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "channel_forbidden",
                    "Not allowed to subscribe to one of these channels");
        }

        // Resume: a valid, recent position replays what was missed; anything else starts from now with `resync`.
        Position.Sent parsed = Position.parse(lastEventId);
        boolean fresh = parsed != null && parsed.sentAt() * 1000
                >= System.currentTimeMillis() - properties.getRealtime().getRetentionHours() * 3_600_000L;
        boolean resync = lastEventId != null && !lastEventId.isEmpty() && !fresh;

        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("X-Accel-Buffering", "no"); // nginx: send each event right away
        SseEmitter emitter = new SseEmitter(0L); // no timeout: the stream stays open
        Stream stream = new Stream(emitter, stored, AuthService.hashToken(token), user.id(), token, names);
        emitter.onCompletion(stream::close);
        emitter.onTimeout(stream::close);
        emitter.onError(e -> stream.close());

        stream.enqueue(SseEmitter.event().reconnectTime(2000));
        if (resync) {
            stream.enqueue(SseEmitter.event().name("resync").data("{}"));
        }
        Thread.ofVirtual().name("unobase-realtime-stream").start(stream::run);
        try {
            Position position = hub.subscribe(stream, fresh ? parsed.position() : null);
            stream.enqueue(SseEmitter.event().name("ready").id(position.format(System.currentTimeMillis()))
                    .data(JSON.writeValueAsString(Map.of("channels", names))));
        } catch (RuntimeException e) {
            log.error("Unobase: realtime", e);
            stream.close();
        }
        return emitter;
    }

    /** The requested channels, without duplicates; 400 {@code invalid_channel} if malformed or too many. */
    static List<String> parseChannels(String raw) {
        String value = raw == null || raw.isBlank() ? "user" : raw;
        Set<String> names = new LinkedHashSet<>();
        for (String part : value.split(",", -1)) {
            names.add(part.trim());
        }
        if (names.size() > MAX_CHANNELS) {
            throw ApiException.badRequest("invalid_channel", "At most " + MAX_CHANNELS + " channels per stream");
        }
        for (String name : names) {
            if (name.length() > 200 || !CHANNEL.matcher(name).matches()) {
                throw ApiException.badRequest("invalid_channel",
                        "Invalid channel name: " + name.substring(0, Math.min(name.length(), 200)));
            }
        }
        return new ArrayList<>(names);
    }

    /** True when the user may subscribe to every channel: {@code user} always, others by realtime.authorize(). */
    boolean authorized(UUID userId, List<String> names) {
        for (String name : names) {
            if (name.equals("user")) {
                continue;
            }
            if (name.startsWith("user:")) {
                return false; // only through `user`, never another user's
            }
            try {
                Boolean ok = db.asUser(userId, jdbc -> jdbc.sql("SELECT realtime.authorize(?)")
                        .param(name).query(Boolean.class).optional().orElse(null));
                if (!Boolean.TRUE.equals(ok)) {
                    return false;
                }
            } catch (RuntimeException e) {
                // No authorize function (or no realtime schema): only `user` is allowed.
                String state = sqlState(e);
                if ("42883".equals(state) || "3F000".equals(state)) {
                    return false;
                }
                throw e;
            }
        }
        return true;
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

    /** One client's stream: the hub's subscriber, and the virtual thread that writes to the client. */
    private final class Stream implements RealtimeHub.Subscriber {
        private final SseEmitter emitter;
        private final Map<String, String> stored;
        private final String tokenHash;
        private final UUID userId;
        private final String token;
        private final List<String> names;
        private final LinkedBlockingQueue<Object> queue = new LinkedBlockingQueue<>();
        private volatile boolean closed;

        Stream(SseEmitter emitter, Map<String, String> stored, String tokenHash, UUID userId, String token,
               List<String> names) {
            this.emitter = emitter;
            this.stored = stored;
            this.tokenHash = tokenHash;
            this.userId = userId;
            this.token = token;
            this.names = names;
        }

        @Override
        public Set<String> channels() {
            return stored.keySet();
        }

        @Override
        public String tokenHash() {
            return tokenHash;
        }

        @Override
        public void deliver(RealtimeHub.Event event) {
            if (queue.size() >= MAX_PENDING) {
                close(); // too slow: it will resume from its last position
                return;
            }
            String data = "{\"channel\":" + JSON.writeValueAsString(stored.get(event.channel()))
                    + ",\"event\":" + JSON.writeValueAsString(event.event())
                    + ",\"payload\":" + event.payload() + "}";
            enqueue(new Delivery(event.position(), data));
        }

        void enqueue(Object item) {
            if (!closed) {
                queue.add(item);
            }
        }

        @Override
        public void close() {
            if (!closed) {
                closed = true;
                hub.unsubscribe(this);
                queue.add(CLOSE);
            }
        }

        /** Writes queued messages; a comment every 25 seconds; checks the session and channels every 30 seconds. */
        void run() {
            long nextPing = System.currentTimeMillis() + HEARTBEAT_MILLIS;
            long nextCheck = System.currentTimeMillis() + CHECK_MILLIS;
            try {
                while (true) {
                    long wait = Math.max(1, Math.min(nextPing, nextCheck) - System.currentTimeMillis());
                    Object item = queue.poll(wait, TimeUnit.MILLISECONDS);
                    if (item == CLOSE || closed) {
                        break;
                    }
                    long now = System.currentTimeMillis();
                    if (item instanceof Delivery delivery) {
                        emitter.send(SseEmitter.event().name("event").id(delivery.position().format(now))
                                .data(delivery.data()));
                    } else if (item != null) {
                        emitter.send((SseEmitter.SseEventBuilder) item);
                    } else if (now >= nextPing) {
                        emitter.send(SseEmitter.event().comment("ping"));
                    }
                    if (item != null || now >= nextPing) {
                        nextPing = now + HEARTBEAT_MILLIS;
                    }
                    if (now >= nextCheck) {
                        nextCheck = now + CHECK_MILLIS;
                        // Still logged in, and still allowed on every channel? Otherwise close: the reconnect
                        // gets 401 or 403.
                        boolean valid = authService.findSession(token).map(u -> u.id().equals(userId)).orElse(false)
                                && authorized(userId, names);
                        if (!valid) {
                            break;
                        }
                    }
                }
            } catch (IOException | RuntimeException e) {
                // The client went away (or the check failed): end the stream.
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            close();
            try {
                emitter.complete();
            } catch (RuntimeException ignored) {
                // already completed
            }
        }
    }

    private record Delivery(Position position, String data) {
    }
}
