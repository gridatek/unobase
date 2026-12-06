package dev.unobase.demo;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.stream.Stream;

import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.Network;
import org.testcontainers.containers.startupcheck.OneShotStartupCheckStrategy;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.MountableFile;

/**
 * Runs {@code flyway migrate} in a container: the same image and settings as the two migrate services in
 * compose.yaml (the framework's SQL, then the project's), so tests migrate the way development, CI and production
 * do. The app itself never migrates.
 */
final class FlywayMigration {

    static final String IMAGE = "flyway/flyway:13.13.0-alpine";

    /** The framework's SQL, migrated first (docs/migrations.md). */
    static final Path FRAMEWORK_SQL = Path.of("..", "..", "..", "framework", "sql").toAbsolutePath().normalize();

    /** The project's db/ folder (tests run from projects/demo/backend). */
    static final Path DB = Path.of("..", "db").toAbsolutePath().normalize();

    static final String APP_USER = "demo_app";
    static final String APP_PASSWORD = "demo_app_test";

    private FlywayMigration() {
    }

    /** A PostgreSQL container reachable by the Flyway container as {@code postgres} on the given network. */
    static PostgreSQLContainer postgres(Network network) {
        return new PostgreSQLContainer("postgres:19").withNetwork(network).withNetworkAliases("postgres");
    }

    /**
     * Migrates the database with the owner (container superuser) account.
     *
     * @return Flyway's output
     * @throws IllegalStateException with Flyway's output when the migration fails
     */
    static String migrate(Network network, PostgreSQLContainer postgres) {
        return migrate(network, postgres, DB);
    }

    /** Migrates with another db/ folder (for example a changed copy, see {@link #copyDb}). */
    static String migrate(Network network, PostgreSQLContainer postgres, Path db) {
        return run(network, postgres, db, true) + run(network, postgres, db, false);
    }

    /**
     * One Flyway run, as a Compose migrate service: the framework's SQL ({@code framework}), or the project's
     * {@code db/} folder.
     */
    private static String run(Network network, PostgreSQLContainer postgres, Path db, boolean framework) {
        StringBuffer output = new StringBuffer();
        String env = "local";
        String locations = framework
                ? String.join(",", "filesystem:/framework/callbacks", "filesystem:/framework/migrations",
                        "filesystem:/framework/functions")
                : String.join(",", "filesystem:/framework/callbacks", "filesystem:/db/migrations",
                        "filesystem:/db/functions", "filesystem:/db/policies", "filesystem:/db/seeds/shared",
                        "filesystem:/db/seeds/" + env);
        String schema = framework ? "ub_flyway" : "private";
        try (GenericContainer<?> flyway = new GenericContainer<>(IMAGE)
                .withNetwork(network)
                .withCopyFileToContainer(MountableFile.forHostPath(FRAMEWORK_SQL), "/framework")
                .withCopyFileToContainer(MountableFile.forHostPath(db), "/db")
                .withEnv("FLYWAY_URL", "jdbc:postgresql://postgres:5432/" + postgres.getDatabaseName())
                .withEnv("FLYWAY_USER", postgres.getUsername())
                .withEnv("FLYWAY_PASSWORD", postgres.getPassword())
                .withEnv("FLYWAY_LOCATIONS", locations)
                .withEnv("FLYWAY_DEFAULT_SCHEMA", schema)
                .withEnv("FLYWAY_SCHEMAS", schema)
                .withEnv("FLYWAY_TABLE", framework ? "schema_history" : "flyway_schema_history")
                .withEnv("FLYWAY_CREATE_SCHEMAS", "true")
                .withEnv("FLYWAY_PLACEHOLDERS_APP_USER", APP_USER)
                .withEnv("FLYWAY_PLACEHOLDERS_APP_PASSWORD", APP_PASSWORD)
                .withEnv("REDGATE_DISABLE_TELEMETRY", "true")
                .withCommand("migrate")
                .withLogConsumer(frame -> output.append(frame.getUtf8String()))
                .withStartupCheckStrategy(new OneShotStartupCheckStrategy().withTimeout(Duration.ofMinutes(3)))) {
            flyway.start();
        } catch (RuntimeException e) {
            awaitOutput(output);
            throw new IllegalStateException(
                    "flyway migrate failed (" + (framework ? "framework" : "project") + "):\n" + output, e);
        }
        return output.toString();
    }

    /** A copy of the project's db/ folder in {@code target}, to change files without touching the real ones. */
    static Path copyDb(Path target) throws IOException {
        try (Stream<Path> paths = Files.walk(DB)) {
            paths.forEach(path -> {
                Path copy = target.resolve(DB.relativize(path).toString());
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

    /** Log frames arrive asynchronously: give the last ones a moment after the container exited. */
    private static void awaitOutput(StringBuffer output) {
        long deadline = System.nanoTime() + Duration.ofSeconds(5).toNanos();
        int length = -1;
        while (System.nanoTime() < deadline && output.length() != length) {
            length = output.length();
            try {
                Thread.sleep(500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }
}
