package dev.unobase.starter.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;

import dev.unobase.starter.UnobaseProperties;
import org.junit.jupiter.api.Test;

/** UB_APP_URL, the frontend's URL for the links in emails (docs/authentication.md): checked like the Node backend. */
class AppUrlTest {

    @Test
    void anHttpUrlWithoutTrailingSlash() {
        for (String url : List.of("http://localhost:10100", "https://app.example.com", "https://example.com/app")) {
            UnobaseProperties properties = new UnobaseProperties();
            properties.setAppUrl(url);
            assertThat(properties.checkAppUrl()).isEqualTo(url);
        }
        for (String url : List.of("https://app.example.com/", "app.example.com", "ftp://x.com", "https://x.com?a=1")) {
            assertThatThrownBy(() -> new UnobaseProperties().setAppUrl(url))
                    .hasMessage("UB_APP_URL must be an http(s) URL without a trailing slash, e.g. "
                            + "https://app.example.com, got: " + url);
        }
    }

    @Test
    void required() {
        assertThatThrownBy(() -> new UnobaseProperties().checkAppUrl())
                .hasMessageStartingWith("UB_APP_URL is required");
    }
}
