package dev.unobase.starter.auth;

import java.time.Duration;

import com.fasterxml.jackson.annotation.JsonInclude;
import dev.unobase.starter.UnobaseProperties;
import dev.unobase.starter.db.CurrentUser;
import dev.unobase.starter.web.ApiException;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /auth/*}: signup, login, logout, the current user, email verification and password reset
 * (docs/authentication.md).
 *
 * <p>Signup and login set an HttpOnly, SameSite=Strict session cookie (web apps) and also return the token
 * in the body, for clients that send {@code Authorization: Bearer <token>} (mobile and others).
 */
@RestController
public class AuthController {

    private final AuthService authService;
    private final UnobaseProperties properties;

    public AuthController(AuthService authService, UnobaseProperties properties) {
        this.authService = authService;
        this.properties = properties;
    }

    public record Credentials(String email, String password) {
    }

    public record TokenBody(String token) {
    }

    public record EmailBody(String email) {
    }

    public record ResetBody(String token, String password) {
    }

    public record UserView(String id, String email, boolean emailVerified) {
        static UserView of(CurrentUser user) {
            return new UserView(user.id().toString(), user.email(), user.emailVerified());
        }
    }

    /** {@code token} is left out after a signup when UB_AUTH_REQUIRE_VERIFIED_EMAIL is on: no session yet. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record SessionView(UserView user, String token) {
    }

    @PostMapping("/auth/signup")
    public ResponseEntity<SessionView> signup(@RequestBody Credentials credentials) {
        AuthService.Session session = authService.signup(credentials.email(), credentials.password());
        return withCookie(ResponseEntity.status(HttpStatus.CREATED), session);
    }

    @PostMapping("/auth/login")
    public ResponseEntity<SessionView> login(@RequestBody Credentials credentials) {
        AuthService.Session session = authService.login(credentials.email(), credentials.password());
        return withCookie(ResponseEntity.ok(), session);
    }

    @PostMapping("/auth/logout")
    public ResponseEntity<Void> logout(HttpServletRequest request) {
        authService.logout(SessionTokens.read(request, properties.getAuth().getCookieName()));
        return ResponseEntity.noContent()
                .header(HttpHeaders.SET_COOKIE, cookie("", Duration.ZERO).toString())
                .build();
    }

    @GetMapping("/auth/me")
    public UserView me() {
        return UserView.of(currentUser());
    }

    /** Open: the link of the verification email may be opened on another device, without a session. */
    @PostMapping("/auth/verify-email")
    public UserView verifyEmail(@RequestBody TokenBody body) {
        return UserView.of(authService.verifyEmail(body.token()));
    }

    @PostMapping("/auth/resend-verification")
    public ResponseEntity<Void> resendVerification() {
        authService.resendVerification(currentUser());
        return ResponseEntity.noContent().build();
    }

    /** Open, and always 204: the answer doesn't tell whether the address has an account. */
    @PostMapping("/auth/forgot-password")
    public ResponseEntity<Void> forgotPassword(@RequestBody EmailBody body) {
        authService.forgotPassword(body.email());
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/auth/reset-password")
    public ResponseEntity<Void> resetPassword(@RequestBody ResetBody body) {
        authService.resetPassword(body.token(), body.password());
        return ResponseEntity.noContent().build();
    }

    private static CurrentUser currentUser() {
        return CurrentUser.get()
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Not logged in"));
    }

    private ResponseEntity<SessionView> withCookie(ResponseEntity.BodyBuilder builder, AuthService.Session session) {
        if (session.token() == null) {
            // UB_AUTH_REQUIRE_VERIFIED_EMAIL: the account exists, the session comes after the email is confirmed.
            return builder.body(new SessionView(UserView.of(session.user()), null));
        }
        Duration maxAge = Duration.ofDays(properties.getAuth().getSessionDays());
        return builder
                .header(HttpHeaders.SET_COOKIE, cookie(session.token(), maxAge).toString())
                .body(new SessionView(UserView.of(session.user()), session.token()));
    }

    private ResponseCookie cookie(String value, Duration maxAge) {
        UnobaseProperties.Auth auth = properties.getAuth();
        return ResponseCookie.from(auth.getCookieName(), value)
                .httpOnly(true)
                .secure(properties.isCookieSecure())
                .sameSite("Strict")
                .path("/")
                .maxAge(maxAge)
                .build();
    }
}
