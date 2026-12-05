package dev.unobase.starter.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Map;

import dev.unobase.starter.UnobaseProperties;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.ResponseEntity;

/**
 * Mode (dev or prod: how the code runs) and environment (local, staging, production: which deployment).
 * See docs/configuration.md#dev-mode-and-environment. In this package to reach the error handler.
 */
class ModeAndEnvironmentTest {

    @Test
    void devModeIsOffByDefault() {
        UnobaseProperties properties = new UnobaseProperties();
        assertThat(properties.isDevMode()).isFalse();
    }

    @Test
    void onlyKnownEnvironmentsAreAccepted() {
        UnobaseProperties properties = new UnobaseProperties();
        for (String environment : new String[] {"local", "staging", "production"}) {
            properties.setEnvironment(environment);
            assertThat(properties.getEnvironment()).isEqualTo(environment);
        }
        assertThatThrownBy(() -> properties.setEnvironment("prod"))
                .hasMessageContaining("UB_ENV must be one of local, staging, production, got: prod");
    }

    @Test
    void theSessionCookieIsSecureOutsideDevModeUnlessConfigured() {
        UnobaseProperties properties = new UnobaseProperties();
        assertThat(properties.isCookieSecure()).isTrue();

        properties.setDevMode(true);
        assertThat(properties.isCookieSecure()).isFalse();

        properties.getAuth().setCookieSecure(true);
        assertThat(properties.isCookieSecure()).isTrue();

        properties.setDevMode(false);
        properties.getAuth().setCookieSecure(false);
        assertThat(properties.isCookieSecure()).isFalse();
    }

    @Test
    void unexpectedDatabaseErrorsShowTheirCauseOnlyInDevMode() {
        UnobaseProperties properties = new UnobaseProperties();
        ApiExceptionHandler handler = new ApiExceptionHandler(properties);
        DataAccessResourceFailureException error = new DataAccessResourceFailureException("connection lost");

        ResponseEntity<Map<String, String>> prod = handler.handleDatabase(error);
        assertThat(prod.getStatusCode().value()).isEqualTo(500);
        assertThat(prod.getBody()).containsEntry("error", "internal_error").containsEntry("message", "Internal error");

        properties.setDevMode(true);
        ResponseEntity<Map<String, String>> dev = handler.handleDatabase(error);
        assertThat(dev.getStatusCode().value()).isEqualTo(500);
        assertThat(dev.getBody()).containsEntry("message", "connection lost");
    }
}
