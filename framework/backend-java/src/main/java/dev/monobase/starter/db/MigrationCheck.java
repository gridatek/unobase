package dev.monobase.starter.db;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import javax.sql.DataSource;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.output.ValidateOutput;
import org.flywaydb.core.api.output.ValidateResult;

/**
 * Startup check: the app never migrates (Flyway runs before it starts, see docs/migrations.md), it only
 * verifies, read-only, that the database matches the project's {@code db/} folder.
 *
 * <p>Fails when a migration is pending or failed, when a repeatable script (function, policy, seed) changed
 * since it was applied, when an applied versioned script was edited, or when a table exists in {@code public}.
 */
public final class MigrationCheck {

    /** Flyway's default schema: project tables and the history table live here, never in public. */
    public static final String DEFAULT_SCHEMA = "private";

    private MigrationCheck() {
    }

    /** The project's Flyway locations, the same as the migrate step: callbacks, migrations, functions… */
    public static String[] locations(Path dbLocation, String environment) {
        Path db = dbLocation.toAbsolutePath().normalize();
        return Stream.of("callbacks", "migrations", "functions", "policies", "seeds/shared", "seeds/" + environment)
                .map(folder -> "filesystem:" + db.resolve(folder))
                .toArray(String[]::new);
    }

    /**
     * Verifies the database is up to date, using the application's (read-only) account.
     *
     * @return the number of applied migrations
     * @throws IllegalStateException naming the scripts when the database is not up to date
     */
    public static int verify(DataSource dataSource, Path dbLocation, String environment) {
        Flyway flyway = Flyway.configure()
                .dataSource(dataSource)
                .locations(locations(dbLocation, environment))
                .defaultSchema(DEFAULT_SCHEMA)
                .schemas(DEFAULT_SCHEMA)
                .createSchemas(false)
                // Callbacks are never run here, but their placeholders must be known to load them.
                .placeholders(Map.of("app_user", "", "app_password", ""))
                .load();

        ValidateResult result;
        try {
            result = flyway.validateWithResult();
        } catch (FlywayException e) {
            throw notUpToDate(List.of(e.getMessage()));
        }
        if (!result.validationSuccessful) {
            List<String> problems = result.invalidMigrations == null || result.invalidMigrations.isEmpty()
                    ? List.of(result.errorDetails != null ? result.errorDetails.errorMessage : "validation failed")
                    : result.invalidMigrations.stream().map(MigrationCheck::describe).toList();
            throw notUpToDate(problems);
        }

        try (Connection connection = dataSource.getConnection()) {
            PublicSchemaGuard.check(connection);
        } catch (SQLException e) {
            throw new IllegalStateException("Monobase: could not check the public schema: " + e.getMessage(), e);
        }
        return flyway.info().applied().length;
    }

    private static String describe(ValidateOutput output) {
        String script = output.filepath != null && !output.filepath.isBlank()
                ? Path.of(output.filepath).getFileName().toString()
                : (output.version != null && !output.version.isBlank() ? "V" + output.version : "")
                        + " " + output.description;
        String detail = output.errorDetails != null ? output.errorDetails.errorMessage : "";
        return script.strip() + ": " + detail;
    }

    private static IllegalStateException notUpToDate(List<String> problems) {
        return new IllegalStateException("Monobase refuses to start: the database is not up to date. "
                + "Run the migrate step first (locally: nx run <project>:migrate). Problems:\n  - "
                + String.join("\n  - ", problems));
    }
}
