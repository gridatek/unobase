package dev.unobase.starter.realtime;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import dev.unobase.starter.auth.AuthService;
import dev.unobase.starter.db.CurrentUser;
import dev.unobase.starter.db.UnobaseDb;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.SmartLifecycle;
import org.springframework.http.HttpHeaders;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.ConcurrentWebSocketSessionDecorator;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import org.springframework.web.socket.server.HandshakeInterceptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Live channels over WebSocket (live.ts), docs/realtime.md: join, leave and broadcast, not stored. Broadcasts are
 * delivered right away to this instance's connections and relayed to the other instances through NOTIFY (received by
 * {@link RealtimeHub}'s listener).
 */
public class LiveHub extends TextWebSocketHandler implements HandshakeInterceptor, SmartLifecycle {

    public static final String SOCKET_PATH = "/realtime/socket";
    /** Closing codes (docs/realtime.md, "Live channels"). */
    public static final CloseStatus UNAUTHORIZED = new CloseStatus(4401, "Not logged in");
    public static final CloseStatus IDLE = new CloseStatus(4408, "Nothing received for too long");

    static final int MAX_MESSAGE_BYTES = 16 * 1024;
    private static final int MAX_MESSAGES_PER_SECOND = 30;
    /** A connection with this much unsent data is too slow: closed (it reconnects). */
    private static final int MAX_BUFFERED_BYTES = 1024 * 1024;

    private static final String HEADERS = "unobase.headers";
    private static final Logger log = LoggerFactory.getLogger(LiveHub.class);
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final UnobaseDb db;
    private final AuthService authService;
    private final String cookieName;
    private final long authMillis;
    private final long idleMillis;
    private final long checkMillis;
    private final String instance = UUID.randomUUID().toString();
    private final Map<String, Connection> connections = new ConcurrentHashMap<>();
    private final Map<String, Set<Connection>> byChannel = new ConcurrentHashMap<>();
    private ScheduledExecutorService scheduler;
    private volatile boolean running;

    private final class Connection {
        final WebSocketSession session;
        volatile CurrentUser user;
        volatile String token;
        volatile String tokenHash;
        /** Stored channel name → the name the client used. */
        final Map<String, String> channels = new ConcurrentHashMap<>();
        volatile long lastSeen = System.currentTimeMillis();
        long windowStart;
        int windowCount;

        Connection(WebSocketSession session) {
            this.session = new ConcurrentWebSocketSessionDecorator(session, 10_000, MAX_BUFFERED_BYTES,
                    ConcurrentWebSocketSessionDecorator.OverflowStrategy.TERMINATE);
        }

        void send(Map<String, Object> message) {
            if (!session.isOpen()) {
                return;
            }
            try {
                session.sendMessage(new TextMessage(JSON.writeValueAsString(message)));
            } catch (IOException | RuntimeException e) {
                close(CloseStatus.SESSION_NOT_RELIABLE); // too slow, or gone: it reconnects
            }
        }

        void close(CloseStatus status) {
            try {
                if (session.isOpen()) {
                    session.close(status);
                }
            } catch (IOException | RuntimeException ignored) {
                // already closed
            }
        }
    }

    public LiveHub(UnobaseDb db, AuthService authService, String cookieName) {
        this(db, authService, cookieName, 10_000, 60_000, 30_000);
    }

    public LiveHub(UnobaseDb db, AuthService authService, String cookieName, long authMillis, long idleMillis,
                   long checkMillis) {
        this.db = db;
        this.authService = authService;
        this.cookieName = cookieName;
        this.authMillis = authMillis;
        this.idleMillis = idleMillis;
        this.checkMillis = checkMillis;
    }

    // ---- Lifecycle -------------------------------------------------------------------------------

    @Override
    public void start() {
        scheduler = Executors.newSingleThreadScheduledExecutor(Thread.ofVirtual().name("unobase-live").factory());
        long idleEvery = Math.min(10_000, idleMillis / 2);
        scheduler.scheduleWithFixedDelay(this::closeIdle, idleEvery, idleEvery, TimeUnit.MILLISECONDS);
        scheduler.scheduleWithFixedDelay(this::checkAll, checkMillis, checkMillis, TimeUnit.MILLISECONDS);
        running = true;
    }

    @Override
    public void stop() {
        running = false;
        for (Connection connection : List.copyOf(connections.values())) {
            connection.close(CloseStatus.GOING_AWAY);
        }
        if (scheduler != null) {
            scheduler.shutdownNow();
        }
    }

    @Override
    public boolean isRunning() {
        return running;
    }

    /** Closes the sockets of a session (logout through this instance). */
    public void closeSession(String tokenHash) {
        for (Connection connection : List.copyOf(connections.values())) {
            if (tokenHash.equals(connection.tokenHash)) {
                connection.close(new CloseStatus(4401, "Logged out"));
            }
        }
    }

    // ---- Handshake: keep the headers needed to log in ---------------------------------------------

    @Override
    public boolean beforeHandshake(ServerHttpRequest request, ServerHttpResponse response, WebSocketHandler handler,
                                   Map<String, Object> attributes) {
        attributes.put(HEADERS, HttpHeaders.copyOf(request.getHeaders()));
        return true;
    }

    @Override
    public void afterHandshake(ServerHttpRequest request, ServerHttpResponse response, WebSocketHandler handler,
                               Exception exception) {
    }

    // ---- Connections -----------------------------------------------------------------------------

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        Connection connection = new Connection(session);
        connections.put(session.getId(), connection);
        // Logged in when it opens: Authorization header (non-browser clients), or the session cookie from the same
        // origin.
        HttpHeaders headers = (HttpHeaders) session.getAttributes().get(HEADERS);
        String token = headers == null ? null
                : Optional.ofNullable(bearer(headers)).orElseGet(() -> sameOrigin(headers) ? cookie(headers) : null);
        if (token != null && login(connection, token)) {
            return;
        }
        scheduler.schedule(() -> {
            if (connection.user == null) {
                connection.close(UNAUTHORIZED);
            }
        }, authMillis, TimeUnit.MILLISECONDS);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        Connection connection = connections.remove(session.getId());
        if (connection != null) {
            for (String stored : List.copyOf(connection.channels.keySet())) {
                leave(connection, stored);
            }
        }
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        Connection connection = connections.get(session.getId());
        if (connection != null) {
            connection.close(CloseStatus.SERVER_ERROR);
        }
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage text) {
        Connection connection = connections.get(session.getId());
        if (connection == null) {
            return;
        }
        connection.lastSeen = System.currentTimeMillis();
        try {
            handle(connection, text.getPayload());
        } catch (RuntimeException e) {
            log.error("Unobase: realtime socket", e);
            connection.send(error(null, "internal_error", "Unexpected error", null));
        }
    }

    private boolean login(Connection connection, String token) {
        Optional<CurrentUser> user = authService.findSession(token);
        if (user.isEmpty()) {
            return false;
        }
        connection.user = user.get();
        connection.token = token;
        connection.tokenHash = AuthService.hashToken(token);
        connection.send(message("type", "ready", "user", Map.of("id", user.get().id().toString(),
                "email", user.get().email())));
        return true;
    }

    private void handle(Connection connection, String text) {
        long now = System.currentTimeMillis();
        if (now - connection.windowStart >= 1000) {
            connection.windowStart = now;
            connection.windowCount = 0;
        }
        if (++connection.windowCount > MAX_MESSAGES_PER_SECOND) {
            connection.send(error(null, "rate_limited", "Too many messages: this one was dropped", null));
            return;
        }

        JsonNode message;
        try {
            message = JSON.readTree(text);
        } catch (RuntimeException e) {
            message = null;
        }
        if (message == null || !message.isObject() || !message.path("type").isString()) {
            connection.send(error(null, "invalid_message", "Messages are JSON objects with a type", null));
            return;
        }
        JsonNode refNode = message.path("ref");
        String ref = refNode.isString() && refNode.asString().length() <= 50 ? refNode.asString() : null;
        String type = message.path("type").asString();

        if (type.equals("ping")) {
            connection.send(withRef(message("type", "pong"), ref));
            return;
        }
        if (type.equals("auth")) {
            if (connection.user != null) {
                connection.send(error(ref, "invalid_message", "Already logged in", null));
                return;
            }
            JsonNode token = message.path("token");
            if (!token.isString() || !login(connection, token.asString())) {
                connection.send(error(ref, "unauthorized", "Invalid or expired session", null));
                connection.close(new CloseStatus(4401, "Invalid or expired session"));
            }
            return;
        }
        CurrentUser user = connection.user;
        if (user == null) {
            connection.send(error(ref, "unauthorized", "Not logged in: send {\"type\": \"auth\", \"token\": …} first",
                    null));
            return;
        }

        JsonNode channelNode = message.path("channel");
        String channel = channelNode.isString() ? channelNode.asString() : null;
        if ((type.equals("join") || type.equals("leave") || type.equals("broadcast"))
                && !Channels.isValidChannel(channel)) {
            connection.send(error(ref, "invalid_channel", "Invalid channel name", null));
            return;
        }
        switch (type) {
            case "join" -> {
                String stored = Channels.stored(channel, user.id());
                if (!connection.channels.containsKey(stored)) {
                    if (connection.channels.size() >= Channels.MAX_CHANNELS) {
                        connection.send(error(ref, "too_many_channels",
                                "At most " + Channels.MAX_CHANNELS + " channels per socket", channel));
                        return;
                    }
                    if (!Channels.mayUse(db, user.id(), channel)) {
                        connection.send(error(ref, "channel_forbidden", "Not allowed to join this channel", channel));
                        return;
                    }
                    if (!connection.session.isOpen()) {
                        return;
                    }
                    connection.channels.put(stored, channel);
                    byChannel.computeIfAbsent(stored, c -> ConcurrentHashMap.newKeySet()).add(connection);
                }
                connection.send(withRef(message("type", "joined", "channel", channel), ref));
            }
            case "leave" -> {
                leave(connection, Channels.stored(channel, user.id()));
                connection.send(withRef(message("type", "left", "channel", channel), ref));
            }
            case "broadcast" -> {
                String stored = Channels.stored(channel, user.id());
                if (!connection.channels.containsKey(stored)) {
                    connection.send(error(ref, "not_joined", "Join the channel before broadcasting to it", channel));
                    return;
                }
                JsonNode eventNode = message.path("event");
                String event = eventNode.isString() ? eventNode.asString() : null;
                if (!Channels.isValidEvent(event)) {
                    connection.send(error(ref, "invalid_message", "Invalid event name", channel));
                    return;
                }
                JsonNode payload = message.has("payload") ? message.get("payload") : JSON.createObjectNode();
                String payloadJson = JSON.writeValueAsString(payload);
                if (payloadJson.getBytes(StandardCharsets.UTF_8).length > Channels.MAX_PAYLOAD_BYTES) {
                    connection.send(error(ref, "payload_too_large",
                            "Payloads are at most " + Channels.MAX_PAYLOAD_BYTES + " bytes of JSON", channel));
                    return;
                }
                deliver(stored, event, payload, user.id().toString(), connection);
                ObjectNode relay = JSON.createObjectNode();
                relay.put("i", instance);
                relay.put("c", stored);
                relay.put("e", event);
                relay.set("p", payload);
                relay.put("f", user.id().toString());
                String relayJson = JSON.writeValueAsString(relay);
                db.asSystem(jdbc -> jdbc.sql("SELECT pg_notify(?, ?)")
                        .param(RealtimeHub.LIVE_CHANNEL).param(relayJson)
                        .query((rs, i) -> 1).list());
            }
            default -> connection.send(error(ref, "invalid_message",
                    "Unknown message type: " + type.substring(0, Math.min(type.length(), 50)), null));
        }
    }

    /** To this instance's connections in the channel, except the sender. */
    private void deliver(String stored, String event, JsonNode payload, String from, Connection except) {
        for (Connection connection : byChannel.getOrDefault(stored, Set.of())) {
            if (connection == except) {
                continue;
            }
            String name = connection.channels.get(stored);
            if (name != null) {
                connection.send(message("type", "broadcast", "channel", name, "event", event, "payload", payload,
                        "from", from));
            }
        }
    }

    /** A broadcast relayed by another instance (called by RealtimeHub's listener thread). */
    public void relayed(String text) {
        try {
            JsonNode relay = JSON.readTree(text);
            if (!instance.equals(relay.path("i").asString())) {
                deliver(relay.path("c").asString(), relay.path("e").asString(), relay.path("p"),
                        relay.path("f").asString(), null);
            }
        } catch (RuntimeException e) {
            log.error("Unobase: realtime relay", e);
        }
    }

    private void leave(Connection connection, String stored) {
        connection.channels.remove(stored);
        byChannel.computeIfPresent(stored, (c, set) -> {
            set.remove(connection);
            return set.isEmpty() ? null : set;
        });
    }

    private void closeIdle() {
        long limit = System.currentTimeMillis() - idleMillis;
        for (Connection connection : List.copyOf(connections.values())) {
            if (connection.lastSeen < limit) {
                connection.close(IDLE);
            }
        }
    }

    /** Still logged in, and still allowed on each channel? */
    private void checkAll() {
        for (Connection connection : List.copyOf(connections.values())) {
            CurrentUser user = connection.user;
            if (user == null || connection.token == null) {
                continue;
            }
            try {
                boolean valid = authService.findSession(connection.token).map(u -> u.id().equals(user.id()))
                        .orElse(false);
                if (!valid) {
                    connection.close(new CloseStatus(4401, "The session ended"));
                    continue;
                }
                for (Map.Entry<String, String> channel : List.copyOf(connection.channels.entrySet())) {
                    if (!Channels.mayUse(db, user.id(), channel.getValue())) {
                        leave(connection, channel.getKey());
                        connection.send(error(null, "channel_forbidden", "No longer allowed in this channel",
                                channel.getValue()));
                    }
                }
            } catch (RuntimeException e) {
                log.error("Unobase: realtime socket check", e);
            }
        }
    }

    // ---- Helpers ---------------------------------------------------------------------------------

    private static Map<String, Object> message(Object... keysAndValues) {
        Map<String, Object> map = new LinkedHashMap<>();
        for (int i = 0; i < keysAndValues.length; i += 2) {
            map.put((String) keysAndValues[i], keysAndValues[i + 1]);
        }
        return map;
    }

    private static Map<String, Object> withRef(Map<String, Object> message, String ref) {
        if (ref != null) {
            message.put("ref", ref);
        }
        return message;
    }

    private static Map<String, Object> error(String ref, String code, String text, String channel) {
        Map<String, Object> error = message("type", "error", "code", code, "message", text);
        if (channel != null) {
            error.put("channel", channel);
        }
        return withRef(error, ref);
    }

    private static String bearer(HttpHeaders headers) {
        String header = headers.getFirst(HttpHeaders.AUTHORIZATION);
        return header != null && header.regionMatches(true, 0, "Bearer ", 0, 7) ? header.substring(7).trim() : null;
    }

    private String cookie(HttpHeaders headers) {
        for (String line : headers.getOrEmpty(HttpHeaders.COOKIE)) {
            for (String part : line.split(";")) {
                int index = part.indexOf('=');
                if (index > 0 && part.substring(0, index).trim().equals(cookieName)) {
                    return part.substring(index + 1).trim();
                }
            }
        }
        return null;
    }

    /** A browser sends the cookie from any site that opens a socket: accept it only from the backend's own origin. */
    private static boolean sameOrigin(HttpHeaders headers) {
        String origin = headers.getOrigin();
        if (origin == null) {
            return true; // not a browser
        }
        try {
            URI uri = URI.create(origin);
            String host = uri.getPort() < 0 ? uri.getHost() : uri.getHost() + ":" + uri.getPort();
            return host != null && host.equalsIgnoreCase(headers.getFirst(HttpHeaders.HOST));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }
}
