package dev.unobase.starter.rpc;

import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import dev.unobase.starter.db.Sql;

/**
 * An exposed SQL function (from the {@code public} schema), as read from the PostgreSQL catalog.
 *
 * @param name        function name
 * @param returnsSet  {@code RETURNS SETOF ...} / {@code RETURNS TABLE (...)}
 * @param returnKind  {@code pg_type.typtype} of the return type: {@code c} = composite (row), {@code b} = base, ...
 * @param returnType  return type, e.g. {@code integer}, {@code private.projects}, {@code void}
 * @param args        input arguments, in order
 */
public record RpcFunction(String name, boolean returnsSet, String returnKind, String returnType, List<Arg> args) {

    public record Arg(String name, String type, boolean hasDefault) {
    }

    public Set<String> argNames() {
        return args.stream().map(Arg::name).collect(Collectors.toSet());
    }

    /**
     * Builds the SQL call, e.g. {@code public."create_project"("project_name" => CAST(... AS text))}.
     * Argument values are read from the JSON request body, bound as the named parameter {@code :body}.
     * Only provided arguments are passed, so SQL defaults apply to the others.
     */
    public String callSql(Set<String> provided) {
        String params = args.stream()
                .filter(a -> provided.contains(a.name()))
                .map(a -> Sql.ident(a.name()) + " => " + valueExpression(a))
                .collect(Collectors.joining(", "));
        return "public." + Sql.ident(name) + "(" + params + ")";
    }

    private static String valueExpression(Arg arg) {
        String key = Sql.literal(arg.name());
        String type = arg.type();
        if (type.equals("json") || type.equals("jsonb")) {
            return "CAST((CAST(:body AS jsonb) -> " + key + ") AS " + type + ")";
        }
        if (type.endsWith("[]")) {
            return "CAST(ARRAY(SELECT jsonb_array_elements_text(CAST(:body AS jsonb) -> " + key + ")) AS " + type + ")";
        }
        return "CAST((CAST(:body AS jsonb) ->> " + key + ") AS " + type + ")";
    }

    /** The full query, returning the result as JSON text (or nothing, for void functions). */
    public String querySql(Set<String> provided) {
        String call = callSql(provided);
        if (isVoid()) {
            return "SELECT " + call;
        }
        if (returnsSet) {
            return "SELECT CAST(coalesce(jsonb_agg(to_jsonb(r)), CAST('[]' AS jsonb)) AS text) FROM " + call + " AS r";
        }
        // One value, a row included: called as a value, so a function that returns no row gives SQL NULL, JSON null.
        // (In FROM, it would give one row of NULL columns: an object whose fields are all null.) Like the Node backend.
        return "SELECT CAST(to_jsonb(" + call + ") AS text)";
    }

    public boolean isVoid() {
        return !returnsSet && returnType.equals("void");
    }
}
