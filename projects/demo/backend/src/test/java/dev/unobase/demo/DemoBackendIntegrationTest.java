package dev.unobase.demo;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.Network;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Starts the real backend against a real PostgreSQL (Testcontainers), migrated by Flyway beforehand,
 * and calls it over HTTP.
 * Each test creates its own users and data, and reads only that data.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class DemoBackendIntegrationTest {

    static final Network NETWORK = Network.newNetwork();
    static final PostgreSQLContainer POSTGRES = FlywayMigration.postgres(NETWORK);

    static {
        // Like production: Flyway migrates first (owner account), then the app starts with the app account.
        POSTGRES.start();
        FlywayMigration.migrate(NETWORK, POSTGRES);
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) throws IOException {
        // The app account was created by the beforeMigrate.sql callback; the app never gets the owner account.
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        // No Mailpit here: emails go to the log (docs/email.md).
        registry.add("unobase.email.smtp.host", () -> "");
        registry.add("spring.datasource.username", () -> FlywayMigration.APP_USER);
        registry.add("spring.datasource.password", () -> FlywayMigration.APP_PASSWORD);
        registry.add("unobase.storage.local.path",
                () -> createTempDirectory().toString());
    }

    private static java.nio.file.Path createTempDirectory() {
        try {
            return Files.createTempDirectory("unobase-storage");
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private static final Pattern TOKEN = Pattern.compile("\"token\"\\s*:\\s*\"([^\"]+)\"");

    @Value("${local.server.port}")
    int port;

    private final HttpClient http = HttpClient.newHttpClient();

    @Test
    void exposedFunctionWorksWithoutLogin() throws Exception {
        assertThat(post("/rpc/hello", "{}", null).body()).isEqualTo("\"Hello, world!\"");
        assertThat(post("/rpc/hello", "{\"name\":\"Unobase\"}", null).body()).isEqualTo("\"Hello, Unobase!\"");
    }

    @Test
    void helloIsAnsweredByTheJavaCodeInsteadOfTheSqlFunction() throws Exception {
        // HelloFunction.java replaces public.hello (docs/architecture.md, "Where the logic lives").
        HttpResponse<String> hello = post("/rpc/hello", "{}", null);
        assertThat(hello.headers().firstValue("X-Demo-Implementation")).hasValue("java");
        assertThat(hello.body()).isEqualTo("\"Hello, world!\"");
        assertThat(post("/rpc/list_my_projects", "{}", null).headers().firstValue("X-Demo-Implementation")).isEmpty();
    }

    @Test
    void prodModeServesNoApiDocument() throws Exception {
        // Dev mode only (docs/openapi.md, OpenApiIntegrationTest): 404 for everyone outside dev mode.
        for (String path : new String[] {"/openapi.json", "/docs"}) {
            HttpResponse<String> response = get(path, null);
            assertThat(response.statusCode()).isEqualTo(404);
            // Field order is not fixed (the error body is a Map): check the fields, not the text.
            assertThat(response.body()).contains("\"error\":\"not_found\"").contains("\"message\":\"Not found\"");
        }
    }

    @Test
    void unknownFunctionIsNotFound() throws Exception {
        assertThat(post("/rpc/does_not_exist", "{}", null).statusCode()).isEqualTo(404);
    }

    @Test
    void privateHelperFunctionIsNotExposed() throws Exception {
        // ub_auth.user_id() lives outside the public schema
        assertThat(post("/rpc/user_id", "{}", null).statusCode()).isEqualTo(404);
    }

    @Test
    void unknownArgumentIsRejected() throws Exception {
        HttpResponse<String> response = post("/rpc/hello", "{\"nope\":1}", null);
        assertThat(response.statusCode()).isEqualTo(400);
        assertThat(response.body()).contains("unknown_argument");
    }

    @Test
    void creatingAProjectRequiresLogin() throws Exception {
        assertThat(post("/rpc/create_project", "{\"project_name\":\"x\"}", null).statusCode()).isEqualTo(403);
    }

    @Test
    void usersOnlySeeTheirOwnProjects() throws Exception {
        String alice = signup();
        String bob = signup();
        String aliceProject = "alice-" + UUID.randomUUID();
        String bobProject = "bob-" + UUID.randomUUID();

        assertThat(post("/rpc/create_project", "{\"project_name\":\"" + aliceProject + "\"}", alice).statusCode())
                .isEqualTo(200);
        assertThat(post("/rpc/create_project", "{\"project_name\":\"" + bobProject + "\"}", bob).statusCode())
                .isEqualTo(200);

        String aliceList = post("/rpc/list_my_projects", "{}", alice).body();
        assertThat(aliceList).contains(aliceProject).doesNotContain(bobProject);

        String bobList = post("/rpc/list_my_projects", "{}", bob).body();
        assertThat(bobList).contains(bobProject).doesNotContain(aliceProject);
    }

    @Test
    void customJavaEndpointRunsAsTheCurrentUser() throws Exception {
        String user = signup();
        post("/rpc/create_project", "{\"project_name\":\"one\"}", user);
        post("/rpc/create_project", "{\"project_name\":\"two\"}", user);

        HttpResponse<String> stats = get("/custom/project-stats", user);
        assertThat(stats.statusCode()).isEqualTo(200);
        assertThat(stats.body()).isEqualTo("{\"projectCount\":2}");

        assertThat(get("/custom/project-stats", null).statusCode()).isEqualTo(401);
    }

    @Test
    void prodModeByDefaultSoTheSessionCookieIsHttpsOnly() throws Exception {
        String email = "user-" + UUID.randomUUID() + "@example.com";
        HttpResponse<String> response = post("/auth/signup",
                "{\"email\":\"" + email + "\",\"password\":\"correct-horse-battery\"}", null);
        assertThat(response.headers().firstValue("Set-Cookie")).get().asString()
                .contains("HttpOnly").contains("SameSite=Strict").contains("Secure");
    }

    // ---- helpers -----------------------------------------------------------------------------

    /** Signs up a new unique user and returns their session token. */
    private String signup() throws Exception {
        String email = "user-" + UUID.randomUUID() + "@example.com";
        HttpResponse<String> response = post("/auth/signup",
                "{\"email\":\"" + email + "\",\"password\":\"correct-horse-battery\"}", null);
        assertThat(response.statusCode()).isEqualTo(201);
        Matcher m = TOKEN.matcher(response.body());
        assertThat(m.find()).isTrue();
        return m.group(1);
    }

    private HttpResponse<String> post(String path, String json, String token) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(uri(path))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json));
        if (token != null) {
            request.header("Authorization", "Bearer " + token);
        }
        return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> get(String path, String token) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(uri(path)).GET();
        if (token != null) {
            request.header("Authorization", "Bearer " + token);
        }
        return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }
}
