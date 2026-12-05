package dev.unobase.starter.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import dev.unobase.starter.UnobaseProperties;

/**
 * Cross-origin requests (docs/deployment.md): the rules shared with the Node backend
 * (framework/backend-node/test/cors.test.ts), and UB_CORS_ORIGINS.
 */
class CorsFilterTest {

    static final String APP = "https://app.example.com";

    private final CorsFilter filter = new CorsFilter(List.of(APP));

    private MockHttpServletResponse run(MockHttpServletRequest request, MockFilterChain chain) throws Exception {
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, chain);
        return response;
    }

    private static MockHttpServletRequest request(String method, String origin) {
        MockHttpServletRequest request = new MockHttpServletRequest(method, "/rpc/hello");
        if (origin != null) {
            request.addHeader("Origin", origin);
        }
        return request;
    }

    private static MockHttpServletRequest preflight(String origin) {
        MockHttpServletRequest request = request("OPTIONS", origin);
        request.addHeader("Access-Control-Request-Method", "POST");
        return request;
    }

    @Test
    void anAllowedOriginGetsTheHeadersAndReachesTheApp() throws Exception {
        MockFilterChain chain = new MockFilterChain();
        MockHttpServletResponse response = run(request("POST", APP), chain);
        assertThat(chain.getRequest()).isNotNull();
        assertThat(response.getHeader("Access-Control-Allow-Origin")).isEqualTo(APP);
        assertThat(response.getHeader("Access-Control-Allow-Credentials")).isEqualTo("true");
        assertThat(response.getHeaders("Vary")).contains("Origin");
    }

    @Test
    void otherOriginsAndSameOriginRequestsPassThroughWithoutCorsHeaders() throws Exception {
        for (String origin : new String[] {"https://evil.example.com", null}) {
            MockFilterChain chain = new MockFilterChain();
            MockHttpServletResponse response = run(request("POST", origin), chain);
            assertThat(chain.getRequest()).isNotNull();
            assertThat(response.getHeader("Access-Control-Allow-Origin")).isNull();
        }
    }

    @Test
    void preflightIs204ForAnAllowedOriginAnd403Otherwise() throws Exception {
        MockFilterChain chain = new MockFilterChain();
        MockHttpServletResponse ok = run(preflight(APP), chain);
        assertThat(chain.getRequest()).isNull(); // answered here, before the security rules
        assertThat(ok.getStatus()).isEqualTo(204);
        assertThat(ok.getHeader("Access-Control-Allow-Origin")).isEqualTo(APP);
        assertThat(ok.getHeader("Access-Control-Allow-Methods")).isEqualTo("GET, POST, PUT, PATCH, DELETE");
        assertThat(ok.getHeader("Access-Control-Allow-Headers"))
                .isEqualTo("Accept, Authorization, Content-Type, Last-Event-ID");
        assertThat(ok.getHeader("Access-Control-Max-Age")).isEqualTo("3600");

        MockHttpServletResponse refused = run(preflight("https://evil.example.com"), new MockFilterChain());
        assertThat(refused.getStatus()).isEqualTo(403);
        assertThat(refused.getContentAsString())
                .isEqualTo("{\"error\":\"forbidden\",\"message\":\"Origin not allowed\"}");
    }

    @Test
    void originsAreSchemeHostAndPortAsBrowsersSendThem() {
        for (String origin : List.of("https://app.example.com", "http://localhost:10100", "https://example.com:8443")) {
            assertThat(CorsFilter.isOrigin(origin)).as(origin).isTrue();
        }
        for (String value : List.of("*", "app.example.com", "https://app.example.com/", "https://a.com/x",
                "http://a.com:80", "ftp://a.com", "https://A.com")) {
            assertThat(CorsFilter.isOrigin(value)).as(value).isFalse();
        }
    }

    @Test
    void corsOriginsAreCheckedAtStartup() {
        UnobaseProperties.Cors cors = new UnobaseProperties().getCors();
        assertThat(cors.getOrigins()).isEmpty();
        cors.setOrigins(List.of(" https://a.com ", "http://localhost:10100", ""));
        assertThat(cors.getOrigins()).containsExactly("https://a.com", "http://localhost:10100");
        assertThatThrownBy(() -> cors.setOrigins(List.of("https://a.com/", "*"))).hasMessage("UB_CORS_ORIGINS: "
                + "\"https://a.com/\", \"*\" not an origin (scheme://host[:port], no path or trailing slash)");
    }
}
