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
 * See docs/configuration.md#mode-and-environment. In this package to reach the error handler.
 */
class ModeAndEnvironmentTest {

    @Test
    void prodIsTheDefaultMode() {
        UnobaseProperties properties = new UnobaseProperties();
        assertThat(properties.getMode()).isEqualTo(UnobaseProperties.Mode.PROD);
        assertThat(properties.isDev()).isFalse();
    }

    @Test
    void onlyKnownEnvironmentsAreAccepted() {
        UnobaseProperties properties = new UnobaseProperties();
        for (String environment : new String[] {"local", "staging", "production"}) {
            properties.setEnvironment(environment);
            assertThat(properties.getEnvironment()).isEqualTo(environment);
        }
        assertThatThrownBy(() -> properties.setEnvironment("prod"))
                .hasMessageContaining("UNOBASE_ENV must be one of local, staging, production, got: prod");
    }

    @Test
    void theSessionCookieIsSecureInProdUnlessConfigured() {
        UnobaseProperties properties = new UnobaseProperties();
        assertThat(properties.isCookieSecure()).isTrue();

        properties.setMode(UnobaseProperties.Mode.DEV);
        assertThat(properties.isCookieSecure()).isFalse();

        properties.getAuth().setCookieSecure(true);
        assertThat(properties.isCookieSecure()).isTrue();

        properties.setMode(UnobaseProperties.Mode.PROD);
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

        properties.setMode(UnobaseProperties.Mode.DEV);
        ResponseEntity<Map<String, String>> dev = handler.handleDatabase(error);
        assertThat(dev.getStatusCode().value()).isEqualTo(500);
        assertThat(dev.getBody()).containsEntry("message", "connection lost");
    }
}
