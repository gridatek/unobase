package dev.monobase.demo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;
import java.util.stream.Stream;

import javax.sql.DataSource;

import dev.monobase.starter.db.MigrationCheck;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.postgresql.ds.PGSimpleDataSource;
import org.testcontainers.containers.Network;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Migrations run before the app (Flyway container, like the Compose migrate service), and the app only checks.
 * See docs/migrations.md.
 */
class MigrationsIntegrationTest {

    static final Network NETWORK = Network.newNetwork();
    static final PostgreSQLContainer POSTGRES = FlywayMigration.postgres(NETWORK);

    @BeforeAll
    static void migrate() {
        POSTGRES.start();
        FlywayMigration.migrate(NETWORK, POSTGRES);
    }

    @AfterAll
    static void stop() {
        POSTGRES.stop();
        NETWORK.close();
    }

    // ---- Startup check -----------------------------------------------------------------------

    @Test
    void upToDateDatabasePassesTheCheck() {
        assertThat(MigrationCheck.verify(app(), FlywayMigration.DB, "local")).isPositive();
    }

    @Test
    void pendingMigrationIsReported(@TempDir Path tmp) throws IOException {
        Path db = copyDb(tmp);
        Files.writeString(db.resolve("migrations/V999__pending_change.sql"), "SELECT 1;\n");

        assertThatThrownBy(() -> MigrationCheck.verify(app(), db, "local"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("not up to date")
                .hasMessageContaining("V999__pending_change.sql");
    }

    @Test
    void changedFunctionIsReported(@TempDir Path tmp) throws IOException {
        Path db = copyDb(tmp);
        Files.writeString(db.resolve("functions/R__1_020_hello.sql"), "-- edited\n", StandardOpenOption.APPEND);

        assertThatThrownBy(() -> MigrationCheck.verify(app(), db, "local"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("R__1_020_hello.sql");
    }

    @Test
    void editedAppliedMigrationIsReported(@TempDir Path tmp) throws IOException {
        Path db = copyDb(tmp);
        Files.writeString(db.resolve("migrations/V3__create_projects.sql"), "-- edited\n", StandardOpenOption.APPEND);

        assertThatThrownBy(() -> MigrationCheck.verify(app(), db, "local"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("V3__create_projects.sql");
    }

    // ---- Callbacks: accounts and rights ------------------------------------------------------

    @Test
    void appAccountCanReadButNotChangeTheHistory() throws SQLException {
        try (Connection app = app().getConnection(); Statement st = app.createStatement()) {
            try (ResultSet rs = st.executeQuery("SELECT count(*) FROM private.flyway_schema_history")) {
                rs.next();
                assertThat(rs.getInt(1)).isPositive();
            }
            assertThatThrownBy(() -> st.execute("DELETE FROM private.flyway_schema_history"))
                    .hasMessageContaining("permission denied");
        }
    }

    @Test
    void requestRolesCannotReadTheHistory() throws SQLException {
        try (Connection app = app().getConnection(); Statement st = app.createStatement()) {
            st.execute("SET ROLE authenticated");
            assertThatThrownBy(() -> st.executeQuery("SELECT count(*) FROM private.flyway_schema_history"))
                    .hasMessageContaining("permission denied");
        }
    }

    @Test
    void appAccountCannotChangeTheSchema() throws SQLException {
        try (Connection app = app().getConnection(); Statement st = app.createStatement()) {
            assertThatThrownBy(() -> st.execute("CREATE TABLE private.not_allowed (id int)"))
                    .hasMessageContaining("permission denied");
        }
    }

    // ---- The public schema rule --------------------------------------------------------------

    @Test
    void tablesInPublicMakeTheMigrationFailAndTheAppRefuseToStart() throws SQLException {
        String table = "oops_" + UUID.randomUUID().toString().replace("-", "");
        try (Connection owner = owner(); Statement st = owner.createStatement()) {
            st.execute("CREATE TABLE public." + table + " (id int)");
            try {
                assertThatThrownBy(() -> FlywayMigration.migrate(NETWORK, POSTGRES))
                        .isInstanceOf(IllegalStateException.class)
                        .hasMessageContaining(table);
                assertThatThrownBy(() -> MigrationCheck.verify(app(), FlywayMigration.DB, "local"))
                        .isInstanceOf(IllegalStateException.class)
                        .hasMessageContaining(table);
            } finally {
                st.execute("DROP TABLE public." + table);
            }
        }
    }

    // ---- helpers -----------------------------------------------------------------------------

    private static DataSource app() {
        PGSimpleDataSource dataSource = new PGSimpleDataSource();
        dataSource.setURL(POSTGRES.getJdbcUrl());
        dataSource.setUser(FlywayMigration.APP_USER);
        dataSource.setPassword(FlywayMigration.APP_PASSWORD);
        return dataSource;
    }

    private static Connection owner() throws SQLException {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    /** A copy of the project's db/ folder, to change files without touching the real ones. */
    private static Path copyDb(Path target) throws IOException {
        Path source = FlywayMigration.DB;
        try (Stream<Path> paths = Files.walk(source)) {
            paths.forEach(path -> {
                Path copy = target.resolve(source.relativize(path).toString());
                try {
                    if (Files.isDirectory(path)) {
                        Files.createDirectories(copy);
                    } else {
                        Files.write(copy, Files.readAllBytes(path));
                    }
                } catch (IOException e) {
                    throw new UncheckedIOException(e);
                }
            });
        }
        return target;
    }
}
