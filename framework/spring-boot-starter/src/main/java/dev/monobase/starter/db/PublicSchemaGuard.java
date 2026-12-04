package dev.monobase.starter.db;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

/**
 * Enforces the schema rule: the {@code public} schema holds only exposed functions, never tables.
 */
public final class PublicSchemaGuard {

    private PublicSchemaGuard() {
    }

    /** Returns the names of tables found in the {@code public} schema. */
    public static List<String> findTables(Connection connection) throws SQLException {
        List<String> tables = new ArrayList<>();
        try (Statement st = connection.createStatement();
             ResultSet rs = st.executeQuery("""
                     SELECT c.relname
                     FROM pg_class c
                     JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
                     ORDER BY c.relname
                     """)) {
            while (rs.next()) {
                tables.add(rs.getString(1));
            }
        }
        return tables;
    }

    /** Throws if any table exists in the {@code public} schema. */
    public static void check(Connection connection) throws SQLException {
        List<String> tables = findTables(connection);
        if (!tables.isEmpty()) {
            throw new IllegalStateException(
                    "Monobase refuses to start: tables are not allowed in the 'public' schema "
                            + "(only exposed functions go there). Move these tables to 'private' "
                            + "or another schema: " + String.join(", ", tables));
        }
    }
}
