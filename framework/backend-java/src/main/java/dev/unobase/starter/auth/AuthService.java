package dev.unobase.starter.auth;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;
import java.util.regex.Pattern;

import dev.unobase.starter.UnobaseProperties;
import dev.unobase.starter.db.CurrentUser;
import dev.unobase.starter.db.UnobaseDb;
import dev.unobase.starter.web.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * Email + password authentication with server-side sessions stored in {@code auth.sessions}.
 * Session tokens are random; only their SHA-256 hash is stored.
 */
public class AuthService {

    private static final Pattern EMAIL = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");
    private static final int MIN_PASSWORD_LENGTH = 8;
    private static final int MAX_PASSWORD_BYTES = 72; // bcrypt limit

    private final UnobaseDb db;
    private final PasswordEncoder passwordEncoder;
    private final UnobaseProperties properties;
    private final SecureRandom random = new SecureRandom();
    private final String dummyHash;
    private final List<Consumer<String>> logoutListeners = new CopyOnWriteArrayList<>();

    public AuthService(UnobaseDb db, PasswordEncoder passwordEncoder, UnobaseProperties properties) {
        this.db = db;
        this.passwordEncoder = passwordEncoder;
        this.properties = properties;
        this.dummyHash = passwordEncoder.encode("unobase-dummy-password");
    }

    public record Session(CurrentUser user, String token) {
    }

    public Session signup(String email, String password) {
        String normalized = normalizeEmail(email);
        validatePassword(password);
        String hash = passwordEncoder.encode(password);

        Optional<UUID> id = db.asSystem(jdbc -> jdbc.sql("""
                        INSERT INTO auth.users (email, password_hash)
                        VALUES (:email, :hash)
                        ON CONFLICT (email) DO NOTHING
                        RETURNING id
                        """)
                .param("email", normalized)
                .param("hash", hash)
                .query(UUID.class)
                .optional());

        UUID userId = id.orElseThrow(() ->
                new ApiException(HttpStatus.CONFLICT, "email_taken", "An account with this email already exists"));
        CurrentUser user = new CurrentUser(userId, normalized);
        return new Session(user, createSession(userId));
    }

    public Session login(String email, String password) {
        String normalized = email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
        Optional<StoredUser> found = db.asSystem(jdbc -> jdbc.sql(
                        "SELECT id, email, password_hash FROM auth.users WHERE email = :email")
                .param("email", normalized)
                .query((rs, i) -> new StoredUser(rs.getObject("id", UUID.class), rs.getString("email"),
                        rs.getString("password_hash")))
                .optional());

        String candidate = password == null ? "" : password;
        // Always run the hash check, so response time does not reveal whether the email exists.
        boolean matches = passwordEncoder.matches(candidate, found.map(StoredUser::passwordHash).orElse(dummyHash));
        if (found.isEmpty() || !matches) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "invalid_credentials", "Invalid email or password");
        }
        StoredUser user = found.get();
        return new Session(new CurrentUser(user.id(), user.email()), createSession(user.id()));
    }

    public Optional<CurrentUser> findSession(String token) {
        if (token == null || token.isBlank()) {
            return Optional.empty();
        }
        return db.asSystem(jdbc -> jdbc.sql("""
                        SELECT u.id, u.email
                        FROM auth.sessions s
                        JOIN auth.users u ON u.id = s.user_id
                        WHERE s.token_hash = :hash AND s.expires_at > now()
                        """)
                .param("hash", hash(token))
                .query((rs, i) -> new CurrentUser(rs.getObject("id", UUID.class), rs.getString("email")))
                .optional());
    }

    public void logout(String token) {
        if (token == null || token.isBlank()) {
            return;
        }
        String tokenHash = hash(token);
        db.asSystem(jdbc -> jdbc.sql("DELETE FROM auth.sessions WHERE token_hash = :hash")
                .param("hash", tokenHash)
                .update());
        for (Consumer<String> listener : logoutListeners) {
            listener.accept(tokenHash);
        }
    }

    /** Called after a logout with the SHA-256 of the session token (the realtime streams of that session close). */
    public void onLogout(Consumer<String> listener) {
        logoutListeners.add(listener);
    }

    /** What is stored in {@code auth.sessions.token_hash}: the SHA-256 of the token, lowercase hex ("" for none). */
    public static String hashToken(String token) {
        return token == null ? "" : hash(token);
    }

    private String createSession(UUID userId) {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        db.asSystem(jdbc -> jdbc.sql("""
                        INSERT INTO auth.sessions (user_id, token_hash, expires_at)
                        VALUES (:userId, :hash, now() + make_interval(days => :days))
                        """)
                .param("userId", userId)
                .param("hash", hash(token))
                .param("days", properties.getAuth().getSessionDays())
                .update());
        return token;
    }

    private static String normalizeEmail(String email) {
        String normalized = email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
        if (!EMAIL.matcher(normalized).matches()) {
            throw ApiException.badRequest("invalid_email", "A valid email address is required");
        }
        return normalized;
    }

    private static void validatePassword(String password) {
        if (password == null || password.length() < MIN_PASSWORD_LENGTH) {
            throw ApiException.badRequest("weak_password",
                    "The password must have at least " + MIN_PASSWORD_LENGTH + " characters");
        }
        if (password.getBytes(StandardCharsets.UTF_8).length > MAX_PASSWORD_BYTES) {
            throw ApiException.badRequest("password_too_long",
                    "The password must be at most " + MAX_PASSWORD_BYTES + " bytes");
        }
    }

    static String hash(String token) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private record StoredUser(UUID id, String email, String passwordHash) {
    }
}
