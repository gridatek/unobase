package dev.monobase.starter.db;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.callback.Callback;
import org.flywaydb.core.api.callback.Context;
import org.flywaydb.core.api.callback.Event;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Prepares the database around Flyway migrations. Runs with the migration (owner) account.
 *
 * <p>Before migrating: creates the {@code anon} and {@code authenticated} roles and the application's
 * login role (from {@code spring.datasource.username/password}), allowed to switch to those roles.
 *
 * <p>After migrating: grants privileges, then refuses to continue if a table exists in {@code public}.
 * <ul>
 *   <li>{@code private} and developer schemas: {@code anon}, {@code authenticated} and the app role may use
 *       the tables, filtered by RLS.</li>
 *   <li>{@code auth} and {@code storage}: tables usable by the app role only (never by user roles directly).</li>
 * </ul>
 */
public class DatabaseBootstrapCallback implements Callback {

    private static final Logger log = LoggerFactory.getLogger(DatabaseBootstrapCallback.class);

    /** Schemas whose tables are reserved to the application itself. */
    private static final Set<String> SYSTEM_SCHEMAS = Set.of("auth", "storage");

    private final String appUser;
    private final String appPassword;
    private final String historySchema;
    private final String historyTable;

    public DatabaseBootstrapCallback(String appUser, String appPassword, String historySchema, String historyTable) {
        this.appUser = appUser;
        this.appPassword = appPassword;
        this.historySchema = historySchema;
        this.historyTable = historyTable;
    }

    @Override
    public boolean supports(Event event, Context context) {
        return event == Event.BEFORE_MIGRATE || event == Event.AFTER_MIGRATE;
    }

    @Override
    public boolean canHandleInTransaction(Event event, Context context) {
        return true;
    }

    @Override
    public void handle(Event event, Context context) {
        try {
            Connection connection = context.getConnection();
            if (event == Event.BEFORE_MIGRATE) {
                createRoles(connection);
            } else {
                grantPrivileges(connection);
                PublicSchemaGuard.check(connection);
            }
        } catch (SQLException e) {
            throw new FlywayException("Monobase database bootstrap failed: " + e.getMessage(), e);
        } catch (IllegalStateException e) {
            throw new FlywayException(e.getMessage(), e);
        }
    }

    @Override
    public String getCallbackName() {
        return "monobase-bootstrap";
    }

    private void createRoles(Connection connection) throws SQLException {
        createRoleIfMissing(connection, "anon", "NOLOGIN");
        createRoleIfMissing(connection, "authenticated", "NOLOGIN");

        if (!hasSeparateAppUser(connection)) {
            log.warn("Monobase: the application uses the same database account as migrations ('{}'). "
                    + "Table owners bypass RLS — use a separate application account in real deployments.", appUser);
            return;
        }
        String login = "LOGIN PASSWORD " + Sql.literal(appPassword == null ? "" : appPassword);
        if (roleExists(connection, appUser)) {
            execute(connection, "ALTER ROLE " + Sql.ident(appUser) + " " + login);
        } else {
            execute(connection, "CREATE ROLE " + Sql.ident(appUser) + " " + login);
        }
        execute(connection, "GRANT anon, authenticated TO " + Sql.ident(appUser));
    }

    private void grantPrivileges(Connection connection) throws SQLException {
        boolean separateApp = hasSeparateAppUser(connection);
        String app = separateApp ? ", " + Sql.ident(appUser) : "";

        for (String schema : userSchemas(connection)) {
            String s = Sql.ident(schema);
            execute(connection, "GRANT USAGE ON SCHEMA " + s + " TO anon, authenticated" + app);
            if (SYSTEM_SCHEMAS.contains(schema)) {
                if (separateApp) {
                    execute(connection, "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA " + s
                            + " TO " + Sql.ident(appUser));
                    execute(connection, "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA " + s
                            + " TO " + Sql.ident(appUser));
                }
            } else {
                execute(connection, "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA " + s
                        + " TO anon, authenticated" + app);
                execute(connection, "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA " + s
                        + " TO anon, authenticated" + app);
            }
        }

        // Flyway's own history table is never usable by the application.
        if (tableExists(connection, historySchema, historyTable)) {
            execute(connection, "REVOKE ALL ON " + Sql.ident(historySchema) + "." + Sql.ident(historyTable)
                    + " FROM anon, authenticated" + app);
        }
    }

    private boolean hasSeparateAppUser(Connection connection) throws SQLException {
        if (appUser == null || appUser.isBlank()) {
            return false;
        }
        try (Statement st = connection.createStatement(); ResultSet rs = st.executeQuery("SELECT current_user")) {
            rs.next();
            return !appUser.equals(rs.getString(1));
        }
    }

    private static List<String> userSchemas(Connection connection) throws SQLException {
        List<String> schemas = new ArrayList<>();
        try (Statement st = connection.createStatement();
             ResultSet rs = st.executeQuery("""
                     SELECT nspname FROM pg_namespace
                     WHERE nspname NOT LIKE 'pg\\_%' AND nspname NOT IN ('information_schema', 'public')
                     ORDER BY nspname
                     """)) {
            while (rs.next()) {
                schemas.add(rs.getString(1));
            }
        }
        return schemas;
    }

    private static void createRoleIfMissing(Connection connection, String role, String options) throws SQLException {
        if (!roleExists(connection, role)) {
            execute(connection, "CREATE ROLE " + Sql.ident(role) + " " + options);
        }
    }

    private static boolean roleExists(Connection connection, String role) throws SQLException {
        try (PreparedStatement ps = connection.prepareStatement("SELECT 1 FROM pg_roles WHERE rolname = ?")) {
            ps.setString(1, role);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    private static boolean tableExists(Connection connection, String schema, String table) throws SQLException {
        try (PreparedStatement ps = connection.prepareStatement(
                "SELECT 1 FROM pg_tables WHERE schemaname = ? AND tablename = ?")) {
            ps.setString(1, schema);
            ps.setString(2, table);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    private static void execute(Connection connection, String sql) throws SQLException {
        try (Statement st = connection.createStatement()) {
            st.execute(sql);
        }
    }
}
