package dev.unobase.starter.openapi;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeSet;
import java.util.stream.Collectors;

import dev.unobase.starter.UnobaseProperties;
import dev.unobase.starter.db.UnobaseDb;
import dev.unobase.starter.rpc.FunctionRegistry;
import dev.unobase.starter.web.ApiException;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.yaml.snakeyaml.Yaml;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/**
 * {@code GET /openapi.json} and {@code GET /docs} (Swagger UI), in dev mode only: 404 otherwise (docs/openapi.md).
 *
 * <p>The document is the framework's fixed spec (framework/spec/openapi.yaml), one path per exposed SQL function, built
 * by framework/spec/openapi-functions.sql, and the project's own spec ({@code <unobase.api.location>/openapi.yaml},
 * when it exists, see {@link ProjectSpec}). The Node backend builds it the same way, so both serve the same document.
 * Built on every request: it always matches the current functions and files, and dev mode only.
 */
@RestController
public class OpenApiController {

    private static final String SPEC_DIR = "unobase/spec/";

    private final UnobaseProperties properties;
    private final FunctionRegistry functions;
    private final UnobaseDb db;
    private final JsonMapper json = JsonMapper.builder().build();

    public OpenApiController(UnobaseProperties properties, FunctionRegistry functions, UnobaseDb db) {
        this.properties = properties;
        this.functions = functions;
        this.db = db;
    }

    @GetMapping(value = "/openapi.json", produces = MediaType.APPLICATION_JSON_VALUE)
    public Map<String, Object> document() {
        requireDev();
        Map<String, Object> document = fixedSpec();
        Map<String, Object> project = ProjectSpec.load(Path.of(properties.getApi().getLocation()), document);

        String names = json.writeValueAsString(new TreeSet<>(functions.all().keySet()));
        String generated = db.asSystem(jdbc -> jdbc.sql(functionsSql()).param(names).query(String.class).single());
        Map<String, Map<String, Object>> parts = json.readValue(generated, new TypeReference<>() {});

        child(document, "paths").putAll(parts.get("paths"));
        child(child(document, "components"), "schemas").putAll(parts.get("schemas"));
        if (project != null) {
            ProjectSpec.merge(document, project);
        }
        return document;
    }

    /** The framework's fixed spec, framework/spec/openapi.yaml (a new copy each time: callers change it). */
    public static Map<String, Object> fixedSpec() {
        return new Yaml().load(read("openapi.yaml"));
    }

    @GetMapping(value = "/docs", produces = MediaType.TEXT_HTML_VALUE)
    public String swaggerUi() {
        requireDev();
        return read("swagger-ui.html");
    }

    private void requireDev() {
        if (!properties.isDevMode()) {
            throw new ApiException(HttpStatus.NOT_FOUND, "not_found", "Not found");
        }
    }

    /** The query, without its comments, with JDBC's parameter marker instead of PostgreSQL's {@code $1}. */
    private static String functionsSql() {
        return read("openapi-functions.sql").lines()
                .filter(line -> !line.strip().startsWith("--"))
                .collect(Collectors.joining("\n"))
                .replace("$1", "?");
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> child(Map<String, Object> parent, String key) {
        return (Map<String, Object>) parent.computeIfAbsent(key, k -> new LinkedHashMap<String, Object>());
    }

    private static String read(String name) {
        try (InputStream in = new ClassPathResource(SPEC_DIR + name).getInputStream()) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException("Unobase: cannot read " + SPEC_DIR + name, e);
        }
    }
}
