package dev.unobase.starter.db;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import dev.unobase.starter.web.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * The logged-in user of the current request (docs/authentication.md). {@code emailVerified}: they confirmed their
 * address; {@code roles}: their app roles (ub_auth.user_roles, e.g. {@code admin}), sorted, given from SQL only.
 */
public record CurrentUser(UUID id, String email, boolean emailVerified, List<String> roles) {

    public CurrentUser {
        roles = List.copyOf(roles);
    }

    public boolean hasRole(String role) {
        return roles.contains(role);
    }

    /** The user of the current request, or empty if not logged in. */
    public static Optional<CurrentUser> get() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getPrincipal() instanceof CurrentUser user) {
            return Optional.of(user);
        }
        return Optional.empty();
    }

    /** The user of the current request, or a 401 {@code unauthorized} error. */
    public static CurrentUser require() {
        return get().orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Not logged in"));
    }

    /**
     * The user of the current request if they have this role: else a 401 {@code unauthorized} (not logged in) or 403
     * {@code forbidden} error. For custom endpoints, like {@code ub_auth.has_role()} in SQL (docs/authentication.md).
     */
    public static CurrentUser requireRole(String role) {
        CurrentUser user = require();
        if (!user.hasRole(role)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "forbidden", "This needs the " + role + " role");
        }
        return user;
    }
}
