package dev.unobase.demo;

import java.util.List;
import java.util.Map;

import dev.unobase.starter.web.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * An RPC function moved to code (docs/architecture.md, "Where the logic lives"), like the Node backend's in
 * backend-node/src/main.ts: Spring picks this route over the framework's {@code /rpc/{name}}, so it replaces the SQL
 * function public.hello, with the same request and response (api/openapi.yaml). Open like every {@code /rpc}
 * function: the route decides who may call it.
 */
@RestController
public class HelloFunction {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @PostMapping(path = "/rpc/hello", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> hello(@RequestBody(required = false) String body) {
        JsonNode args;
        try {
            args = body == null || body.isBlank() ? JSON.createObjectNode() : JSON.readTree(body);
        } catch (JacksonException e) {
            args = null;
        }
        if (args == null || !args.isObject()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "invalid_body",
                    "The request body must be a JSON object of named arguments");
        }
        List<String> unknown = args.properties().stream().map(Map.Entry::getKey)
                .filter(key -> !key.equals("name")).toList();
        if (!unknown.isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "unknown_argument",
                    "Unknown argument(s): " + String.join(", ", unknown));
        }
        JsonNode name = args.get("name");
        if (name != null && !name.isString()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "invalid_input", "name must be a string");
        }
        String greeting = "Hello, " + (name == null ? "world" : name.asString()) + "!";
        return ResponseEntity.ok()
                .header("X-Demo-Implementation", "java")
                .body(JSON.writeValueAsString(greeting));
    }
}
