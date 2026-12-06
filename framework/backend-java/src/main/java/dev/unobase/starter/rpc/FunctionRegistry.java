package dev.unobase.starter.rpc;

import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

import dev.unobase.starter.db.UnobaseDb;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The functions exposed at {@code POST /rpc/<name>}: every function in the {@code public} schema,
 * except functions that belong to an extension.
 *
 * <p>Not exposed (with a warning): overloaded names, unnamed / OUT / VARIADIC arguments,
 * and functions returning a pseudo-type other than {@code void} (e.g. {@code trigger}).
 *
 * <p>The list is cached. In dev mode, at most once per check interval (1 second), the registry reads the latest
 * entry of Flyway's history table; when a migration ran since the last load, it reloads the list. So after
 * {@code unobase migrate}, new and changed functions are exposed without restarting the backend.
 * Outside dev mode the list is read once (no check interval): a deploy restarts the backend.
 */
public class FunctionRegistry {

    private static final Logger log = LoggerFactory.getLogger(FunctionRegistry.class);

    private static final String QUERY = """
            SELECT p.proname                                   AS name,
                   p.proretset                                 AS returns_set,
                   CAST(t.typtype AS text)                     AS return_kind,
                   format_type(p.prorettype, NULL)             AS return_type,
                   p.proargnames                               AS arg_names,
                   p.proargmodes IS NOT NULL                   AS has_arg_modes,
                   p.pronargs                                  AS arg_count,
                   p.pronargdefaults                           AS default_count,
                   ARRAY(SELECT format_type(a.oid, NULL)
                         FROM unnest(CAST(p.proargtypes AS oid[])) WITH ORDINALITY AS a(oid, pos)
                         ORDER BY a.pos)                       AS arg_types
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            JOIN pg_type t ON t.oid = p.prorettype
            WHERE n.nspname = 'public'
              AND p.prokind = 'f'
              AND NOT EXISTS (SELECT 1 FROM pg_depend d
                              WHERE d.classid = CAST('pg_proc' AS regclass) AND d.objid = p.oid AND d.deptype = 'e')
            ORDER BY p.proname
            """;

    /**
     * The last Flyway runs: a row is added to a history table each time a migration or a repeatable script is
     * applied, the framework's or the project's. Ranks only grow, so their sum changes with any new row.
     */
    private static final String HISTORY_VERSION = """
            SELECT (SELECT coalesce(max(installed_rank), 0) FROM ub_flyway.schema_history)
                 + (SELECT coalesce(max(installed_rank), 0) FROM private.flyway_schema_history)
            """;

    public static final Duration DEFAULT_CHECK_INTERVAL = Duration.ofSeconds(1);

    private final UnobaseDb db;
    private final long checkIntervalNanos;
    private volatile Map<String, RpcFunction> functions;
    private volatile long version;
    private volatile long checkedAt;

    public FunctionRegistry(UnobaseDb db) {
        this(db, DEFAULT_CHECK_INTERVAL);
    }

    /**
     * @param checkInterval how often to look for a new migration: {@code Duration.ZERO} on every call,
     *                      {@code null} never (the list is read once)
     */
    public FunctionRegistry(UnobaseDb db, Duration checkInterval) {
        this.db = db;
        this.checkIntervalNanos = checkInterval == null ? Long.MAX_VALUE : checkInterval.toNanos();
    }

    public Optional<RpcFunction> find(String name) {
        return Optional.ofNullable(all().get(name));
    }

    public Map<String, RpcFunction> all() {
        Map<String, RpcFunction> current = functions;
        if (current != null && System.nanoTime() - checkedAt < checkIntervalNanos) {
            return current;
        }
        synchronized (this) {
            if (functions != null && System.nanoTime() - checkedAt < checkIntervalNanos) {
                return functions;
            }
            long latest = historyVersion();
            if (functions == null || latest != version) {
                functions = load();
                version = latest;
            }
            checkedAt = System.nanoTime();
            return functions;
        }
    }

    /** Reloads the functions from the database catalog now. */
    public synchronized void refresh() {
        long latest = historyVersion();
        functions = load();
        version = latest;
        checkedAt = System.nanoTime();
    }

    private long historyVersion() {
        return db.asSystem(jdbc -> jdbc.sql(HISTORY_VERSION).query(Long.class).single());
    }

    private Map<String, RpcFunction> load() {
        List<Candidate> candidates = db.asSystem(jdbc -> jdbc.sql(QUERY).query(FunctionRegistry::candidate).list());

        Map<String, Integer> counts = new HashMap<>();
        candidates.forEach(c -> counts.merge(c.name(), 1, Integer::sum));

        Map<String, RpcFunction> result = new HashMap<>();
        Set<String> skipped = new HashSet<>();
        for (Candidate c : candidates) {
            String problem = counts.get(c.name()) > 1 ? "overloaded name" : c.problem();
            if (problem != null) {
                if (skipped.add(c.name())) {
                    log.warn("Unobase: public.{} is not exposed ({})", c.name(), problem);
                }
                continue;
            }
            result.put(c.name(), c.function());
        }
        log.info("Unobase: exposing {} function(s) at /rpc: {}", result.size(), result.keySet().stream().sorted().toList());
        return Collections.unmodifiableMap(result);
    }

    private static Candidate candidate(ResultSet rs, int row) throws SQLException {
        String name = rs.getString("name");
        boolean returnsSet = rs.getBoolean("returns_set");
        String returnKind = rs.getString("return_kind");
        String returnType = rs.getString("return_type");
        String[] argNames = strings(rs.getArray("arg_names"));
        boolean hasArgModes = rs.getBoolean("has_arg_modes");
        int argCount = rs.getInt("arg_count");
        int defaultCount = rs.getInt("default_count");
        String[] argTypes = strings(rs.getArray("arg_types"));

        if (hasArgModes) {
            return new Candidate(name, null, "OUT, INOUT, VARIADIC or TABLE arguments are not supported");
        }
        if (returnKind.equals("p") && !returnType.equals("void")) {
            return new Candidate(name, null, "returns pseudo-type " + returnType);
        }
        List<RpcFunction.Arg> args = new ArrayList<>();
        for (int i = 0; i < argCount; i++) {
            String argName = argNames != null && i < argNames.length ? argNames[i] : null;
            if (argName == null || argName.isEmpty()) {
                return new Candidate(name, null, "all arguments must have a name");
            }
            args.add(new RpcFunction.Arg(argName, argTypes[i], i >= argCount - defaultCount));
        }
        return new Candidate(name, new RpcFunction(name, returnsSet, returnKind, returnType, List.copyOf(args)), null);
    }

    private static String[] strings(Array array) throws SQLException {
        return array == null ? null : (String[]) array.getArray();
    }

    private record Candidate(String name, RpcFunction function, String problem) {
    }
}
