package dev.unobase.starter.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.UUID;

import dev.unobase.starter.db.CurrentUser;
import dev.unobase.starter.web.ApiException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

/** The role check for custom endpoints (docs/authentication.md, "Roles"), like requireRole in the Node backend. */
class CurrentUserRolesTest {

    @AfterEach
    void logOut() {
        SecurityContextHolder.clearContext();
    }

    private static void logIn(List<String> roles) {
        CurrentUser user = new CurrentUser(UUID.randomUUID(), "a@example.com", true, roles);
        SecurityContextHolder.getContext().setAuthentication(new TestingAuthenticationToken(user, null));
    }

    @Test
    void notLoggedIn() {
        assertThatThrownBy(() -> CurrentUser.requireRole("admin"))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.status()).isEqualTo(HttpStatus.UNAUTHORIZED));
    }

    @Test
    void withoutTheRole() {
        logIn(List.of("editor"));
        assertThatThrownBy(() -> CurrentUser.requireRole("admin"))
                .hasMessage("This needs the admin role")
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("forbidden"));
    }

    @Test
    void withTheRole() {
        logIn(List.of("admin", "editor"));
        assertThat(CurrentUser.requireRole("admin").hasRole("editor")).isTrue();
    }
}
