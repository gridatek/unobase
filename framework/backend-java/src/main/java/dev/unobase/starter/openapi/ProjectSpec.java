package dev.unobase.starter.openapi;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.yaml.snakeyaml.Yaml;

/**
 * The project's own spec (docs/openapi.md, "Custom endpoints"): {@code <unobase.api.location>/openapi.yaml}, written by
 * hand, describing the project's routes. Checked when the backend starts and merged into {@code /openapi.json}, with
 * the same rules as the Node backend (project.ts).
 */
public final class ProjectSpec {

    public static final String FILE = "openapi.yaml";

    /** Paths of the framework: a project's spec can't describe them. */
    private static final List<String> RESERVED_PREFIXES = List.of("/auth", "/rpc", "/storage", "/realtime",
            "/actuator");
    private static final List<String> RESERVED_PATHS = List.of("/openapi.json", "/docs");
    private static final List<String> ALLOWED_KEYS = List.of("paths", "components", "tags");
    private static final List<String> ALLOWED_COMPONENTS = List.of("schemas", "responses");
    private static final Pattern NAME = Pattern.compile("^[A-Za-z][A-Za-z0-9_]*$");
    private static final Pattern REF = Pattern.compile("^#/components/(schemas|responses)/([^/]+)$");
    private static final List<String> METHODS = List.of("get", "put", "post", "delete", "options", "head", "patch",
            "trace");
    private static final List<String> PATH_FIELDS = List.of("parameters", "summary", "description");
    /**
     * {@code /rpc/<name>}: an RPC function moved to the backend's code (docs/architecture.md, "Where the logic lives").
     * The only framework path a project's spec can describe: its route replaces the SQL function of that name.
     */
    private static final Pattern RPC_OVERRIDE = Pattern.compile("^/rpc/([a-z_][a-z0-9_]*)$");

    /** A route of the app: an HTTP method and a path pattern ({@code /custom/projects/{id}}). */
    public record Route(String method, String path) {
    }

    /** The project's spec breaks a rule: the backend refuses to start. */
    public static class InvalidProjectSpecException extends IllegalStateException {
        public InvalidProjectSpecException(Path file, List<String> problems) {
            super("Unobase: invalid project spec " + file + ":\n  - " + String.join("\n  - ", problems));
        }
    }

    private ProjectSpec() {
    }

    /**
     * Reads and checks the project's spec against the framework's fixed spec. Returns null when the file doesn't
     * exist (a project without documented custom endpoints).
     *
     * @return {@code paths}, {@code components} ({@code schemas}, {@code responses}) and {@code tags}
     */
    public static Map<String, Object> load(Path location, Map<String, Object> framework) {
        Path file = location.resolve(FILE);
        if (!Files.exists(file)) {
            return null;
        }
        Object raw;
        try {
            raw = new Yaml().load(Files.readString(file, StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new UncheckedIOException("Unobase: cannot read " + file, e);
        } catch (RuntimeException e) {
            throw new InvalidProjectSpecException(file, List.of("not valid YAML: " + e.getMessage()));
        }
        if (raw == null) {
            raw = new LinkedHashMap<>();
        }
        if (!(raw instanceof Map<?, ?> map)) {
            throw new InvalidProjectSpecException(file, List.of("the file must be a YAML object"));
        }
        List<String> problems = new ArrayList<>();
        for (Object key : map.keySet()) {
            if (!ALLOWED_KEYS.contains(String.valueOf(key))) {
                problems.add("unknown key \"" + key + "\" (allowed: " + String.join(", ", ALLOWED_KEYS) + ")");
            }
        }
        Object paths = map.containsKey("paths") ? map.get("paths") : new LinkedHashMap<>();
        Object components = map.containsKey("components") ? map.get("components") : new LinkedHashMap<>();
        Object tags = map.containsKey("tags") ? map.get("tags") : new ArrayList<>();
        int before = problems.size();
        if (!(paths instanceof Map)) {
            problems.add("\"paths\" must be an object");
        }
        if (!(components instanceof Map)) {
            problems.add("\"components\" must be an object");
        }
        if (!(tags instanceof List)) {
            problems.add("\"tags\" must be a list");
        }
        if (problems.size() > before) {
            throw new InvalidProjectSpecException(file, problems);
        }

        Map<String, Object> frameworkPaths = child(framework, "paths");
        Map<String, Object> frameworkComponents = child(framework, "components");
        for (Map.Entry<?, ?> entry : ((Map<?, ?>) paths).entrySet()) {
            String path = String.valueOf(entry.getKey());
            if (!path.startsWith("/")) {
                problems.add("path \"" + path + "\" must start with /");
            } else if (RPC_OVERRIDE.matcher(path).matches()) {
                rpcOverrideProblems(path, entry.getValue(), problems);
            } else if (isReserved(path) || frameworkPaths.containsKey(path)) {
                problems.add("path \"" + path + "\" is the framework's ("
                        + String.join(", ", Stream.concat(RESERVED_PREFIXES.stream(), RESERVED_PATHS.stream())
                        .toList()) + ")");
            }
            if (!(entry.getValue() instanceof Map<?, ?> item)) {
                problems.add("path \"" + path + "\" must be an object");
            } else {
                for (Object method : item.keySet()) {
                    if (!METHODS.contains(String.valueOf(method)) && !PATH_FIELDS.contains(String.valueOf(method))) {
                        problems.add("path \"" + path + "\": unknown method \"" + method + "\"");
                    }
                }
            }
        }

        Map<String, Object> ownComponents = new LinkedHashMap<>();
        ownComponents.put("schemas", new LinkedHashMap<>());
        ownComponents.put("responses", new LinkedHashMap<>());
        for (Map.Entry<?, ?> kind : ((Map<?, ?>) components).entrySet()) {
            String name = String.valueOf(kind.getKey());
            if (!ALLOWED_COMPONENTS.contains(name)) {
                problems.add("unknown component kind \"" + name + "\" (allowed: "
                        + String.join(", ", ALLOWED_COMPONENTS) + ")");
                continue;
            }
            if (!(kind.getValue() instanceof Map<?, ?> entries)) {
                problems.add("\"components." + name + "\" must be an object");
                continue;
            }
            for (Object entryName : entries.keySet()) {
                String component = String.valueOf(entryName);
                if (!NAME.matcher(component).matches()) {
                    problems.add(name + " name \"" + component + "\" must match " + NAME.pattern());
                } else if (child(frameworkComponents, name).containsKey(component)) {
                    problems.add(name + " name \"" + component + "\" is the framework's");
                }
            }
            ownComponents.put(name, entries);
        }

        Map<String, Object> spec = new LinkedHashMap<>();
        spec.put("paths", paths);
        spec.put("components", ownComponents);
        spec.put("tags", tags);

        Set<String> refs = new LinkedHashSet<>();
        collectRefs(spec, refs);
        for (String ref : refs) {
            Matcher match = REF.matcher(ref);
            boolean exists = match.matches()
                    && (child(ownComponents, match.group(1)).containsKey(match.group(2))
                    || child(frameworkComponents, match.group(1)).containsKey(match.group(2)));
            if (!exists) {
                problems.add("$ref \"" + ref + "\" points to no schema or response of the project or the framework");
            }
        }
        if (!problems.isEmpty()) {
            throw new InvalidProjectSpecException(file, problems);
        }
        return spec;
    }

    /** An {@code /rpc/<name>} path describes one function, like the generated ones: only post, its operationId, tag. */
    private static void rpcOverrideProblems(String path, Object value, List<String> problems) {
        if (!(value instanceof Map<?, ?> item)) {
            return;
        }
        String name = path.substring("/rpc/".length());
        List<String> others = item.keySet().stream().map(String::valueOf)
                .filter(key -> METHODS.contains(key) && !key.equals("post")).toList();
        if (!others.isEmpty()) {
            problems.add("path \"" + path + "\" is an RPC function: only post, got " + String.join(", ", others));
        }
        if (!(item.get("post") instanceof Map<?, ?> post)) {
            problems.add("path \"" + path + "\" is an RPC function: it needs post");
            return;
        }
        if (!name.equals(post.get("operationId"))) {
            problems.add("path \"" + path + "\": operationId must be \"" + name + "\"");
        }
        if (!(post.get("tags") instanceof List<?> tags) || !tags.contains("functions")) {
            problems.add("path \"" + path + "\": tags must include \"functions\"");
        }
    }

    /** Adds the project's paths, components and tags to the document (after the fixed spec and the functions). */
    @SuppressWarnings("unchecked")
    public static void merge(Map<String, Object> document, Map<String, Object> project) {
        child(document, "paths").putAll((Map<String, Object>) project.get("paths"));
        Map<String, Object> components = child(document, "components");
        Map<String, Object> own = (Map<String, Object>) project.get("components");
        child(components, "schemas").putAll(child(own, "schemas"));
        child(components, "responses").putAll(child(own, "responses"));
        List<Object> tags = (List<Object>) project.get("tags");
        if (!tags.isEmpty()) {
            List<Object> all = new ArrayList<>((List<Object>) document.getOrDefault("tags", List.of()));
            all.addAll(tags);
            document.put("tags", all);
        }
    }

    /**
     * Warnings (dev mode, docs/openapi.md): routes of the project that the spec doesn't describe, and operations of
     * the spec without a route. The framework's own paths are left out.
     */
    public static List<String> compareRoutes(Map<String, Object> project, List<Route> routes) {
        Set<String> described = new LinkedHashSet<>();
        if (project != null) {
            for (Map.Entry<String, Object> entry : child(project, "paths").entrySet()) {
                if (entry.getValue() instanceof Map<?, ?> item) {
                    for (Object method : item.keySet()) {
                        if (METHODS.contains(String.valueOf(method))) {
                            described.add(String.valueOf(method).toUpperCase() + " " + shape(entry.getKey()));
                        }
                    }
                }
            }
        }
        Map<String, String> actual = new LinkedHashMap<>();
        for (Route route : routes) {
            if (route.path().contains("*")
                    || (isReserved(route.path()) && !RPC_OVERRIDE.matcher(route.path()).matches())) {
                continue;
            }
            actual.put(route.method() + " " + shape(route.path()), route.method() + " " + route.path());
        }
        List<String> warnings = new ArrayList<>();
        actual.forEach((key, route) -> {
            if (!described.contains(key)) {
                warnings.add("route " + route + " is not described in the project spec (api/" + FILE + ")");
            }
        });
        for (String key : described) {
            if (!actual.containsKey(key)) {
                warnings.add("the project spec describes " + key.replace("{}", "{…}") + ", but no route answers it");
            }
        }
        return warnings;
    }

    /** {@code /custom/projects/{id}} → {@code /custom/projects/{}}. */
    private static String shape(String path) {
        return path.replaceAll("\\{[^}]+}", "{}");
    }

    private static boolean isReserved(String path) {
        return RESERVED_PATHS.contains(path)
                || RESERVED_PREFIXES.stream().anyMatch(p -> path.equals(p) || path.startsWith(p + "/"));
    }

    private static void collectRefs(Object value, Set<String> out) {
        if (value instanceof Map<?, ?> map) {
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                if ("$ref".equals(entry.getKey()) && entry.getValue() instanceof String ref) {
                    out.add(ref);
                } else {
                    collectRefs(entry.getValue(), out);
                }
            }
        } else if (value instanceof List<?> list) {
            list.forEach(v -> collectRefs(v, out));
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> child(Map<String, Object> parent, String key) {
        Object value = parent.get(key);
        if (value instanceof Map) {
            return (Map<String, Object>) value;
        }
        Map<String, Object> created = new LinkedHashMap<>();
        parent.put(key, created);
        return created;
    }
}
