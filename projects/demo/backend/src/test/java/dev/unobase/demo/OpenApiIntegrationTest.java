package dev.unobase.demo;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.Network;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/**
 * GET /openapi.json and GET /docs in dev mode (docs/openapi.md): the fixed spec plus the demo's functions, generated
 * from PostgreSQL. Dev mode off (404) is covered by the Playwright API tests. The Node backend has the same tests
 * (framework/backend-node/test/openapi.it.ts), and CI checks that both serve the same document.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = "UB_DEV_MODE=true")
class OpenApiIntegrationTest {

    static final Network NETWORK = Network.newNetwork();
    static final PostgreSQLContainer POSTGRES = FlywayMigration.postgres(NETWORK);

    static {
        POSTGRES.start();
        FlywayMigration.migrate(NETWORK, POSTGRES);
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        // No Mailpit here: emails go to the log (docs/email.md).
        registry.add("unobase.email.smtp.host", () -> "");
        registry.add("spring.datasource.username", () -> FlywayMigration.APP_USER);
        registry.add("spring.datasource.password", () -> FlywayMigration.APP_PASSWORD);
    }

    @Value("${local.server.port}")
    int port;

    private final HttpClient http = HttpClient.newHttpClient();
    private final JsonMapper json = JsonMapper.builder().build();

    private HttpResponse<String> get(String path) throws Exception {
        return http.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).GET().build(),
                HttpResponse.BodyHandlers.ofString());
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> at(Map<String, Object> node, String... keys) {
        Map<String, Object> current = node;
        for (String key : keys) {
            current = (Map<String, Object>) current.get(key);
        }
        return current;
    }

    @Test
    void swaggerUiLoadsTheDocument() throws Exception {
        HttpResponse<String> response = get("/docs");
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                type -> assertThat(type).startsWith("text/html"));
        assertThat(response.body()).contains("swagger-ui-bundle.js").contains("url: '/openapi.json'");
    }

    /** The demo's own spec, projects/demo/api/openapi.yaml (docs/openapi.md, "Custom endpoints"). */
    @Test
    @SuppressWarnings("unchecked")
    void documentHasTheProjectSpec() throws Exception {
        Map<String, Object> doc = json.readValue(get("/openapi.json").body(), new TypeReference<>() {});
        assertThat(at(doc, "paths", "/custom/project-stats")).containsKey("get");
        assertThat(at(doc, "paths", "/custom/projects/{id}")).containsKey("get");
        assertThat(at(doc, "components", "schemas")).containsKeys("ProjectStats", "ProjectSummary", "User");
        assertThat(at(doc, "components", "responses")).containsKeys("ProjectNotFound", "Unauthorized");
        List<Map<String, Object>> tags = (List<Map<String, Object>>) doc.get("tags");
        assertThat(tags.getLast()).containsEntry("name", "custom");
    }

    @Test
    void documentHasTheFixedSpecAndOnePathPerFunction() throws Exception {
        HttpResponse<String> response = get("/openapi.json");
        assertThat(response.statusCode()).isEqualTo(200);
        Map<String, Object> doc = json.readValue(response.body(), new TypeReference<>() {});

        assertThat(doc.get("openapi")).isEqualTo("3.1.1");
        Map<String, Object> paths = at(doc, "paths");
        assertThat(paths).containsKey("/auth/login");
        assertThat(paths.keySet().stream().filter(p -> p.startsWith("/rpc/") && !p.equals("/rpc/{function}")))
                .containsExactlyInAnyOrder("/rpc/admin_overview", "/rpc/hello", "/rpc/create_project",
                        "/rpc/list_my_projects", "/rpc/delete_project", "/rpc/my_profile", "/rpc/set_avatar");

        Map<String, Object> remove = at(paths, "/rpc/delete_project", "post");
        assertThat(remove.get("summary")).isEqualTo("Deletes one of my projects.");
        assertThat(at(remove, "requestBody", "content", "application/json", "schema")).isEqualTo(Map.of(
                "type", "object",
                "properties", Map.of("project_id", Map.of("type", "string", "format", "uuid")),
                "required", List.of("project_id"),
                "additionalProperties", false));

        assertThat(at(paths, "/rpc/list_my_projects", "post", "responses", "200", "content", "application/json",
                "schema")).isEqualTo(Map.of("type", "array", "items",
                        Map.of("$ref", "#/components/schemas/private.projects")));

        Map<String, Object> project = at(doc, "components", "schemas", "private.projects");
        assertThat(project.get("description")).isEqualTo("A project, owned by one user.");
        assertThat(project.get("required")).isEqualTo(List.of("id", "owner_id", "name", "created_at", "summary"));
        assertThat(at(project, "properties", "created_at")).isEqualTo(Map.of("type", "string", "format", "date-time"));
        // A column that may be NULL (V3__project_summary.sql).
        assertThat(at(project, "properties", "summary")).isEqualTo(Map.of(
                "anyOf", List.of(Map.of("type", "string"), Map.of("type", "null")),
                "description",
                "Filled in the background shortly after the project is created (a job). Null until then."));
        assertThat(at(doc, "components", "schemas")).containsKey("StoredFile");
    }
}
