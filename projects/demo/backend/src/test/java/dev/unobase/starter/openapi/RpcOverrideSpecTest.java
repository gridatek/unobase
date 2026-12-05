package dev.unobase.starter.openapi;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * {@code /rpc/<name>} in the project's spec: an RPC function moved to code (docs/architecture.md, "Where the logic
 * lives"), with the same rules as the Node backend's project.test.ts.
 */
class RpcOverrideSpecTest {

    @TempDir
    Path folder;

    @Test
    void anRpcFunctionInCodeIsDescribedLikeTheGeneratedOnes() throws IOException {
        Map<String, Object> project = load("""
                paths:
                  /rpc/hello:
                    post:
                      tags: [functions]
                      operationId: hello
                      responses: { '200': { description: A greeting } }
                """);
        Map<String, Object> document = OpenApiController.fixedSpec();
        ProjectSpec.merge(document, project);
        assertThat(((Map<?, ?>) document.get("paths")).containsKey("/rpc/hello")).isTrue();

        // Dev mode: its route is compared with the spec.
        assertThat(ProjectSpec.compareRoutes(project, List.of(
                new ProjectSpec.Route("POST", "/rpc/hello"),
                new ProjectSpec.Route("POST", "/rpc/goodbye"))))
                .containsExactly("route POST /rpc/goodbye is not described in the project spec (api/openapi.yaml)");
    }

    @Test
    void itHasOnlyPostItsOperationIdAndTheFunctionsTag() {
        assertThatThrownBy(() -> load("""
                paths:
                  /rpc/one: { get: { responses: {} } }
                  /rpc/two: { post: { operationId: other, responses: {} } }
                  /rpc/three: { post: { operationId: three, tags: [custom], responses: {} } }
                  /rpc/hello/more: { post: { responses: {} } }
                """))
                .hasMessageContaining("path \"/rpc/one\" is an RPC function: only post, got get")
                .hasMessageContaining("path \"/rpc/one\" is an RPC function: it needs post")
                .hasMessageContaining("path \"/rpc/two\": operationId must be \"two\"")
                .hasMessageContaining("path \"/rpc/two\": tags must include \"functions\"")
                .hasMessageContaining("path \"/rpc/three\": tags must include \"functions\"")
                .hasMessageContaining("path \"/rpc/hello/more\" is the framework's");
    }

    private Map<String, Object> load(String yaml) throws IOException {
        Files.writeString(folder.resolve("openapi.yaml"), yaml);
        return ProjectSpec.load(folder, OpenApiController.fixedSpec());
    }
}
