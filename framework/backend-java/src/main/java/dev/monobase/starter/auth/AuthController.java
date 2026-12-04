package dev.monobase.starter.auth;

import java.time.Duration;

import dev.monobase.starter.MonobaseProperties;
import dev.monobase.starter.db.CurrentUser;
import dev.monobase.starter.web.ApiException;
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
 * {@code /auth/signup}, {@code /auth/login}, {@code /auth/logout}, {@code /auth/me}.
 *
 * <p>Signup and login set an HttpOnly, SameSite=Strict session cookie (web apps) and also return the token
 * in the body, for clients that send {@code Authorization: Bearer <token>} (mobile and others).
 */
@RestController
public class AuthController {

    private final AuthService authService;
    private final MonobaseProperties properties;

    public AuthController(AuthService authService, MonobaseProperties properties) {
        this.authService = authService;
        this.properties = properties;
    }

    public record Credentials(String email, String password) {
    }

    public record UserView(String id, String email) {
        static UserView of(CurrentUser user) {
            return new UserView(user.id().toString(), user.email());
        }
    }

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
        return CurrentUser.get()
                .map(UserView::of)
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Not logged in"));
    }

    private ResponseEntity<SessionView> withCookie(ResponseEntity.BodyBuilder builder, AuthService.Session session) {
        Duration maxAge = Duration.ofDays(properties.getAuth().getSessionDays());
        return builder
                .header(HttpHeaders.SET_COOKIE, cookie(session.token(), maxAge).toString())
                .body(new SessionView(UserView.of(session.user()), session.token()));
    }

    private ResponseCookie cookie(String value, Duration maxAge) {
        MonobaseProperties.Auth auth = properties.getAuth();
        return ResponseCookie.from(auth.getCookieName(), value)
                .httpOnly(true)
                .secure(properties.isCookieSecure())
                .sameSite("Strict")
                .path("/")
                .maxAge(maxAge)
                .build();
    }
}
