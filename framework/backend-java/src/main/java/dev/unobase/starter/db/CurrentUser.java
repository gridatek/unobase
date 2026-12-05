package dev.unobase.starter.db;

import java.util.Optional;
import java.util.UUID;

import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * The logged-in user of the current request; {@code emailVerified}: they confirmed their address (docs/authentication.md).
 */
public record CurrentUser(UUID id, String email, boolean emailVerified) {

    /** The user of the current request, or empty if not logged in. */
    public static Optional<CurrentUser> get() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getPrincipal() instanceof CurrentUser user) {
            return Optional.of(user);
        }
        return Optional.empty();
    }
}
