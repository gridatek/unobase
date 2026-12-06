package dev.unobase.starter.db;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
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
 * verifies, read-only, that the database matches the framework's SQL (the one this starter comes with, in its jar)
 * and the project's {@code db/} folder, each against its own history table.
 *
 * <p>Fails when a migration is pending or failed, when a repeatable script (function, policy, seed) changed
 * since it was applied, when an applied versioned script was edited, or when a table exists in {@code public}.
 */
public final class MigrationCheck {

    /** Flyway's default schema: project tables and the project's history table live here, never in public. */
    public static final String DEFAULT_SCHEMA = "private";

    /** The schema of the framework's history table, {@code ub_flyway.schema_history}. */
    public static final String FRAMEWORK_SCHEMA = "ub_flyway";

    /** The framework's SQL (framework/sql), copied into the jar: its migrations and functions. */
    public static final String[] FRAMEWORK_LOCATIONS = {
        "classpath:unobase/sql/migrations", "classpath:unobase/sql/functions"
    };

    private MigrationCheck() {
    }

    /** The project's Flyway locations, the same as the migrate step: migrations, functions, policies, seeds. */
    public static String[] locations(Path dbLocation, String environment) {
        Path db = dbLocation.toAbsolutePath().normalize();
        return Stream.of("migrations", "functions", "policies", "seeds/shared", "seeds/" + environment)
                .map(folder -> "filesystem:" + db.resolve(folder))
                .toArray(String[]::new);
    }

    /**
     * Verifies the database is up to date, using the application's (read-only) account.
     *
     * @return the number of applied migrations, the framework's and the project's
     * @throws IllegalStateException naming the scripts when the database is not up to date
     */
    public static int verify(DataSource dataSource, Path dbLocation, String environment) {
        Flyway framework = Flyway.configure()
                .dataSource(dataSource)
                .locations(FRAMEWORK_LOCATIONS)
                .defaultSchema(FRAMEWORK_SCHEMA)
                .schemas(FRAMEWORK_SCHEMA)
                .table("schema_history")
                .createSchemas(false)
                .load();
        Flyway project = Flyway.configure()
                .dataSource(dataSource)
                .locations(locations(dbLocation, environment))
                .defaultSchema(DEFAULT_SCHEMA)
                .schemas(DEFAULT_SCHEMA)
                .createSchemas(false)
                // Callbacks are never run here, but their placeholders must be known to load them.
                .placeholders(Map.of("app_user", "", "app_password", ""))
                .load();

        List<String> problems = new ArrayList<>();
        problems.addAll(validate(framework).stream().map(problem -> "framework SQL, " + problem).toList());
        problems.addAll(validate(project));
        if (!problems.isEmpty()) {
            throw notUpToDate(problems);
        }

        try (Connection connection = dataSource.getConnection()) {
            PublicSchemaGuard.check(connection);
        } catch (SQLException e) {
            throw new IllegalStateException("Unobase: could not check the public schema: " + e.getMessage(), e);
        }
        return framework.info().applied().length + project.info().applied().length;
    }

    /** Flyway's validation of one history table; one message per problem, none when it is up to date. */
    private static List<String> validate(Flyway flyway) {
        ValidateResult result;
        try {
            result = flyway.validateWithResult();
        } catch (FlywayException e) {
            return List.of(e.getMessage());
        }
        if (result.validationSuccessful) {
            return List.of();
        }
        return result.invalidMigrations == null || result.invalidMigrations.isEmpty()
                ? List.of(result.errorDetails != null ? result.errorDetails.errorMessage : "validation failed")
                : result.invalidMigrations.stream().map(MigrationCheck::describe).toList();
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
        return new IllegalStateException("Unobase refuses to start: the database is not up to date. "
                + "Run the migrate step first (locally: unobase migrate). Problems:\n  - "
                + String.join("\n  - ", problems));
    }
}
