package dev.unobase.starter.auth;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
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
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * Email + password authentication with server-side sessions stored in {@code ub_auth.sessions}, email verification and
 * password reset (docs/authentication.md). Session tokens and the tokens of the links sent by email are random; only
 * their SHA-256 hash is stored. Like the Node backend's auth/service.ts.
 */
public class AuthService {

    private static final Pattern EMAIL = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");
    private static final int MIN_PASSWORD_LENGTH = 8;
    private static final int MAX_PASSWORD_BYTES = 72; // bcrypt limit

    /** How long the links sent by email work, in hours. */
    private static final int VERIFY_EMAIL_HOURS = 24;
    private static final int RESET_PASSWORD_HOURS = 1;
    /** At most one email of each kind per user in this time (seconds): no flooding someone's inbox. */
    private static final int EMAIL_INTERVAL_SECONDS = 60;

    private static final String VERIFY_EMAIL = "verify_email";
    private static final String RESET_PASSWORD = "reset_password";

    private final UnobaseDb db;
    private final PasswordEncoder passwordEncoder;
    private final UnobaseProperties properties;
    private final String appUrl;
    private final SecureRandom random = new SecureRandom();
    private final String dummyHash;
    private final List<Consumer<String>> logoutListeners = new CopyOnWriteArrayList<>();

    public AuthService(UnobaseDb db, PasswordEncoder passwordEncoder, UnobaseProperties properties) {
        this.db = db;
        this.passwordEncoder = passwordEncoder;
        this.properties = properties;
        this.appUrl = properties.checkAppUrl();
        this.dummyHash = passwordEncoder.encode("unobase-dummy-password");
    }

    /** A new session; {@code token} is null after a signup when UB_AUTH_REQUIRE_VERIFIED_EMAIL is on. */
    public record Session(CurrentUser user, String token) {
    }

    /** Creates the account and sends the verification email, in one transaction; then a session, unless one must wait. */
    public Session signup(String email, String password) {
        String normalized = normalizeEmail(email);
        validatePassword(password);
        String hash = passwordEncoder.encode(password);

        CurrentUser user = db.asSystem(jdbc -> {
            CurrentUser created = jdbc.sql("""
                            INSERT INTO ub_auth.users (email, password_hash)
                            VALUES (:email, :hash)
                            ON CONFLICT (email) DO NOTHING
                            RETURNING id, email, email_verified_at, '{}'::text[] AS roles
                            """)
                    .param("email", normalized)
                    .param("hash", hash)
                    .query((rs, i) -> user(rs))
                    .optional()
                    .orElseThrow(() -> new ApiException(HttpStatus.CONFLICT, "email_taken",
                            "An account with this email already exists"));
            sendLink(jdbc, created.id(), created.email(), VERIFY_EMAIL);
            return created;
        });
        boolean waits = properties.getAuth().isRequireVerifiedEmail();
        return new Session(user, waits ? null : createSession(user.id()));
    }

    public Session login(String email, String password) {
        String normalized = email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
        Optional<StoredUser> found = db.asSystem(jdbc -> jdbc.sql(
                        "SELECT u.id, u.email, u.email_verified_at, u.password_hash, "
                                + "array(SELECT r.role FROM ub_auth.user_roles r WHERE r.user_id = u.id ORDER BY r.role) AS roles "
                                + "FROM ub_auth.users u WHERE u.email = :email")
                .param("email", normalized)
                .query((rs, i) -> new StoredUser(user(rs), rs.getString("password_hash")))
                .optional());

        String candidate = password == null ? "" : password;
        // Always run the hash check, so response time does not reveal whether the email exists.
        boolean matches = passwordEncoder.matches(candidate, found.map(StoredUser::passwordHash).orElse(dummyHash));
        if (found.isEmpty() || !matches) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "invalid_credentials", "Invalid email or password");
        }
        CurrentUser user = found.get().user();
        if (properties.getAuth().isRequireVerifiedEmail() && !user.emailVerified()) {
            throw new ApiException(HttpStatus.FORBIDDEN, "email_not_verified",
                    "Confirm your email address first: open the link we sent you");
        }
        return new Session(user, createSession(user.id()));
    }

    public Optional<CurrentUser> findSession(String token) {
        if (token == null || token.isBlank()) {
            return Optional.empty();
        }
        return db.asSystem(jdbc -> jdbc.sql("""
                        SELECT u.id, u.email, u.email_verified_at,
                               array(SELECT r.role FROM ub_auth.user_roles r WHERE r.user_id = u.id
                                     ORDER BY r.role) AS roles
                        FROM ub_auth.sessions s
                        JOIN ub_auth.users u ON u.id = s.user_id
                        WHERE s.token_hash = :hash AND s.expires_at > now()
                        """)
                .param("hash", hash(token))
                .query((rs, i) -> user(rs))
                .optional());
    }

    public void logout(String token) {
        if (token == null || token.isBlank()) {
            return;
        }
        String tokenHash = hash(token);
        db.asSystem(jdbc -> jdbc.sql("DELETE FROM ub_auth.sessions WHERE token_hash = :hash")
                .param("hash", tokenHash)
                .update());
        loggedOut(List.of(tokenHash));
    }

    /** {@code POST /auth/verify-email}: the link of the verification email. Works once; no login needed. */
    public CurrentUser verifyEmail(String token) {
        return db.asSystem(jdbc -> {
            Link link = useLink(jdbc, token, VERIFY_EMAIL);
            return jdbc.sql("""
                            UPDATE ub_auth.users u SET email_verified_at = coalesce(u.email_verified_at, now())
                            WHERE u.id = :id AND u.email = :email
                            RETURNING u.id, u.email, u.email_verified_at,
                                      array(SELECT r.role FROM ub_auth.user_roles r WHERE r.user_id = u.id
                                            ORDER BY r.role) AS roles
                            """)
                    .param("id", link.userId())
                    .param("email", link.email())
                    .query((rs, i) -> user(rs))
                    .optional()
                    .orElseThrow(AuthService::invalidLink); // the address changed since the link was sent
        });
    }

    /** {@code POST /auth/resend-verification}: another verification email for the logged-in user. */
    public void resendVerification(CurrentUser current) {
        db.asSystem(jdbc -> {
            CurrentUser user = jdbc.sql("SELECT id, email, email_verified_at FROM ub_auth.users WHERE id = :id")
                    .param("id", current.id())
                    .query((rs, i) -> user(rs))
                    .optional()
                    .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Not logged in"));
            if (user.emailVerified()) {
                throw new ApiException(HttpStatus.CONFLICT, "already_verified", "Your email address is already confirmed");
            }
            if (!sendLink(jdbc, user.id(), user.email(), VERIFY_EMAIL)) {
                throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "too_many_requests",
                        "An email was just sent: wait a minute before asking again");
            }
            return null;
        });
    }

    /**
     * {@code POST /auth/forgot-password}: a reset link by email, if an account has this address. Always succeeds, so
     * the answer doesn't tell whether the address has an account; at most one email a minute per account.
     */
    public void forgotPassword(String email) {
        String normalized = normalizeEmail(email);
        db.asSystem(jdbc -> {
            jdbc.sql("SELECT id, email, email_verified_at FROM ub_auth.users WHERE email = :email")
                    .param("email", normalized)
                    .query((rs, i) -> user(rs))
                    .optional()
                    .ifPresent(user -> sendLink(jdbc, user.id(), user.email(), RESET_PASSWORD));
            return null;
        });
    }

    /**
     * {@code POST /auth/reset-password}: the link of the reset email, with the new password. Works once. Logs out every
     * session of the account, and confirms the address (the link proved the user reads it).
     */
    public void resetPassword(String token, String password) {
        validatePassword(password);
        String hash = passwordEncoder.encode(password);
        List<String> sessions = db.asSystem(jdbc -> {
            Link link = useLink(jdbc, token, RESET_PASSWORD);
            jdbc.sql("""
                            UPDATE ub_auth.users
                            SET password_hash = :hash,
                                email_verified_at = coalesce(email_verified_at, CASE WHEN email = :email THEN now() END)
                            WHERE id = :id
                            """)
                    .param("hash", hash)
                    .param("email", link.email())
                    .param("id", link.userId())
                    .update();
            jdbc.sql("DELETE FROM ub_auth.tokens WHERE user_id = :id AND purpose = 'reset_password'")
                    .param("id", link.userId())
                    .update();
            return jdbc.sql("DELETE FROM ub_auth.sessions WHERE user_id = :id RETURNING token_hash")
                    .param("id", link.userId())
                    .query(String.class)
                    .list();
        });
        loggedOut(sessions);
    }

    /** Called after a logout with the SHA-256 of the session token (the realtime streams of that session close). */
    public void onLogout(Consumer<String> listener) {
        logoutListeners.add(listener);
    }

    /** What is stored in {@code ub_auth.sessions.token_hash}: the SHA-256 of the token, lowercase hex ("" for none). */
    public static String hashToken(String token) {
        return token == null ? "" : hash(token);
    }

    /**
     * Creates a link token and sends its email (SQL: ub_auth.send_verification_email /
     * ub_auth.send_password_reset_email), in
     * the caller's transaction. False, sending nothing, when one was sent less than a minute ago.
     */
    private boolean sendLink(JdbcClient jdbc, UUID userId, String email, String purpose) {
        // One link request at a time per user: two at once can't both pass the check below.
        jdbc.sql("SELECT 1 FROM ub_auth.users WHERE id = :id FOR UPDATE")
                .param("id", userId)
                .query(Integer.class)
                .list();
        jdbc.sql("DELETE FROM ub_auth.tokens WHERE user_id = :id AND expires_at <= now()").param("id", userId).update();
        boolean recent = !jdbc.sql("""
                        SELECT 1 FROM ub_auth.tokens
                        WHERE user_id = :id AND purpose = :purpose
                          AND created_at > now() - make_interval(secs => :seconds)
                        """)
                .param("id", userId)
                .param("purpose", purpose)
                .param("seconds", EMAIL_INTERVAL_SECONDS)
                .query(Integer.class)
                .list()
                .isEmpty();
        if (recent) {
            return false;
        }
        String token = newToken();
        boolean verify = purpose.equals(VERIFY_EMAIL);
        jdbc.sql("""
                        INSERT INTO ub_auth.tokens (token_hash, user_id, purpose, email, expires_at)
                        VALUES (:hash, :id, :purpose, :email, now() + make_interval(hours => :hours))
                        """)
                .param("hash", hash(token))
                .param("id", userId)
                .param("purpose", purpose)
                .param("email", email)
                .param("hours", verify ? VERIFY_EMAIL_HOURS : RESET_PASSWORD_HOURS)
                .update();
        String link = appUrl + (verify ? "/verify-email?token=" : "/reset-password?token=") + token;
        String function = verify ? "ub_auth.send_verification_email" : "ub_auth.send_password_reset_email";
        jdbc.sql("SELECT " + function + "(:id, :email, :link)")
                .param("id", userId)
                .param("email", email)
                .param("link", link)
                .query(Long.class)
                .single();
        return true;
    }

    /** Uses up a link token: its user and address, or {@code 400 invalid_token} (unknown, already used or expired). */
    private static Link useLink(JdbcClient jdbc, String token, String purpose) {
        if (token == null || token.isBlank()) {
            throw invalidLink();
        }
        return jdbc.sql("""
                        DELETE FROM ub_auth.tokens WHERE token_hash = :hash AND purpose = :purpose
                        RETURNING user_id, email, expires_at > now() AS valid
                        """)
                .param("hash", hash(token))
                .param("purpose", purpose)
                .query((rs, i) -> new Link(rs.getObject("user_id", UUID.class), rs.getString("email"),
                        rs.getBoolean("valid")))
                .optional()
                .filter(Link::valid)
                .orElseThrow(AuthService::invalidLink);
    }

    private String createSession(UUID userId) {
        String token = newToken();
        db.asSystem(jdbc -> jdbc.sql("""
                        INSERT INTO ub_auth.sessions (user_id, token_hash, expires_at)
                        VALUES (:userId, :hash, now() + make_interval(days => :days))
                        """)
                .param("userId", userId)
                .param("hash", hash(token))
                .param("days", properties.getAuth().getSessionDays())
                .update());
        return token;
    }

    private String newToken() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private void loggedOut(List<String> tokenHashes) {
        for (String tokenHash : tokenHashes) {
            for (Consumer<String> listener : logoutListeners) {
                listener.accept(tokenHash);
            }
        }
    }

    /** A user row: id, email, email_verified_at, and roles (a text[]) where they matter. */
    private static CurrentUser user(ResultSet rs) throws SQLException {
        List<String> roles = List.of();
        if (hasColumn(rs, "roles")) {
            roles = List.of((String[]) rs.getArray("roles").getArray());
        }
        return new CurrentUser(rs.getObject("id", UUID.class), rs.getString("email"),
                rs.getObject("email_verified_at") != null, roles);
    }

    private static boolean hasColumn(ResultSet rs, String name) throws SQLException {
        ResultSetMetaData meta = rs.getMetaData();
        for (int i = 1; i <= meta.getColumnCount(); i++) {
            if (meta.getColumnLabel(i).equals(name)) {
                return true;
            }
        }
        return false;
    }

    private static ApiException invalidLink() {
        return ApiException.badRequest("invalid_token", "This link is invalid or has expired");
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

    private record StoredUser(CurrentUser user, String passwordHash) {
    }

    private record Link(UUID userId, String email, boolean valid) {
    }
}
