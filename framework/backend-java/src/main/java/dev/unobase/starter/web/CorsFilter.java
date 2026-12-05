package dev.unobase.starter.web;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Collection;
import java.util.Locale;
import java.util.Set;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Cross-origin requests from the frontends of {@code UB_CORS_ORIGINS} (docs/deployment.md, frontend on another origin),
 * with the same rules as the Node backend (framework/backend-node/src/cors.ts):
 * <ul>
 * <li>an allowed origin gets {@code Access-Control-Allow-Origin} and {@code -Allow-Credentials} on every response,
 * errors included;</li>
 * <li>a preflight ({@code OPTIONS} with {@code Access-Control-Request-Method}) is answered here, before the security
 * rules: 204 with the allowed methods and headers for an allowed origin, 403 otherwise;</li>
 * <li>everything else passes through unchanged.</li>
 * </ul>
 * Spring's own CORS support isn't used: it answers 403 to any request from another origin, which would differ from the
 * Node backend, and can refuse same-origin requests behind a proxy that changes the Host header.
 */
public class CorsFilter extends OncePerRequestFilter {

    public static final String METHODS = "GET, POST, PUT, PATCH, DELETE";
    public static final String HEADERS = "Accept, Authorization, Content-Type, Last-Event-ID";
    public static final String MAX_AGE = "3600";

    private final Set<String> origins;

    public CorsFilter(Collection<String> origins) {
        this.origins = Set.copyOf(origins);
    }

    /** {@code scheme://host[:port]}, as a browser sends it in {@code Origin}: no path, no trailing slash. */
    public static boolean isOrigin(String value) {
        try {
            URI uri = URI.create(value);
            String scheme = uri.getScheme();
            boolean web = "http".equals(scheme) || "https".equals(scheme);
            if (!web || uri.getHost() == null || uri.getRawUserInfo() != null) {
                return false;
            }
            int port = uri.getPort();
            boolean defaultPort = port == ("http".equals(scheme) ? 80 : 443);
            String origin = scheme + "://" + uri.getHost().toLowerCase(Locale.ROOT)
                    + (port < 0 || defaultPort ? "" : ":" + port);
            return origin.equals(value);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        boolean ok = origin != null && origins.contains(origin);
        response.addHeader(HttpHeaders.VARY, HttpHeaders.ORIGIN);
        if (ok) {
            response.setHeader(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, origin);
            response.setHeader(HttpHeaders.ACCESS_CONTROL_ALLOW_CREDENTIALS, "true");
        }
        if ("OPTIONS".equals(request.getMethod()) && origin != null
                && request.getHeader(HttpHeaders.ACCESS_CONTROL_REQUEST_METHOD) != null) {
            if (!ok) {
                response.setStatus(HttpServletResponse.SC_FORBIDDEN);
                response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                response.getOutputStream().write("{\"error\":\"forbidden\",\"message\":\"Origin not allowed\"}"
                        .getBytes(StandardCharsets.UTF_8));
                return;
            }
            response.setHeader(HttpHeaders.ACCESS_CONTROL_ALLOW_METHODS, METHODS);
            response.setHeader(HttpHeaders.ACCESS_CONTROL_ALLOW_HEADERS, HEADERS);
            response.setHeader(HttpHeaders.ACCESS_CONTROL_MAX_AGE, MAX_AGE);
            response.setStatus(HttpServletResponse.SC_NO_CONTENT);
            return;
        }
        chain.doFilter(request, response);
    }
}
