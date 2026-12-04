package dev.monobase.starter.rpc;

import java.sql.Array;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

import dev.monobase.starter.db.MonobaseDb;
import dev.monobase.starter.web.ApiException;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code POST /rpc/<name>}: calls the exposed SQL function {@code public.<name>}.
 *
 * <p>The request body is a JSON object of named arguments, e.g. {@code {"project_name": "Website"}}.
 * The call runs as the current user ({@code authenticated}) or {@code anon}, so RLS applies.
 * The result is serialized to JSON by PostgreSQL.
 */
@RestController
public class RpcController {

    private final FunctionRegistry registry;
    private final MonobaseDb db;

    public RpcController(FunctionRegistry registry, MonobaseDb db) {
        this.registry = registry;
        this.db = db;
    }

    @PostMapping(path = "/rpc/{name}", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> call(@PathVariable String name, @RequestBody(required = false) String body) {
        RpcFunction function = registry.find(name)
                .orElseThrow(() -> ApiException.notFound("Function not found: " + name));
        String json = body == null || body.isBlank() ? "{}" : body;

        String result = db.asCurrentUser(jdbc -> {
            Set<String> provided = argumentNames(jdbc, json);
            validate(function, provided);
            List<String> rows = jdbc.sql(function.querySql(provided))
                    .param("body", json)
                    .query((rs, i) -> rs.getString(1))
                    .list();
            return function.isVoid() || rows.isEmpty() ? null : rows.getFirst();
        });

        if (function.isVoid()) {
            return ResponseEntity.noContent().build();
        }
        return ResponseEntity.ok(result == null ? "null" : result);
    }

    /** Reads the argument names from the JSON body (parsed by PostgreSQL). */
    private static Set<String> argumentNames(org.springframework.jdbc.core.simple.JdbcClient jdbc, String json) {
        List<String[]> keys = jdbc.sql("""
                        SELECT CASE WHEN jsonb_typeof(b) = 'object'
                                    THEN ARRAY(SELECT jsonb_object_keys(b)) END
                        FROM (SELECT CAST(:body AS jsonb) AS b) AS x
                        """)
                .param("body", json)
                .query((rs, i) -> {
                    Array array = rs.getArray(1);
                    return array == null ? null : (String[]) array.getArray();
                })
                .list();
        String[] names = keys.getFirst();
        if (names == null) {
            throw ApiException.badRequest("invalid_body", "The request body must be a JSON object of named arguments");
        }
        return new HashSet<>(List.of(names));
    }

    private static void validate(RpcFunction function, Set<String> provided) {
        Set<String> unknown = new TreeSet<>(provided);
        unknown.removeAll(function.argNames());
        if (!unknown.isEmpty()) {
            throw ApiException.badRequest("unknown_argument", "Unknown argument(s): " + String.join(", ", unknown));
        }
        Set<String> missing = new TreeSet<>();
        for (RpcFunction.Arg arg : function.args()) {
            if (!arg.hasDefault() && !provided.contains(arg.name())) {
                missing.add(arg.name());
            }
        }
        if (!missing.isEmpty()) {
            throw ApiException.badRequest("missing_argument", "Missing argument(s): " + String.join(", ", missing));
        }
    }
}
