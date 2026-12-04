package dev.monobase.demo;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import dev.monobase.starter.db.MonobaseDb;
import dev.monobase.starter.rpc.FunctionRegistry;
import dev.monobase.starter.rpc.RpcFunction;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.postgresql.ds.PGSimpleDataSource;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.Network;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * After a migrate, new and changed functions are exposed without restarting the backend (docs/migrations.md).
 * Its own database: the migrations here add a function the project's db/ folder doesn't have.
 */
class FunctionRefreshIntegrationTest {

    static final Network NETWORK = Network.newNetwork();
    static final PostgreSQLContainer POSTGRES = FlywayMigration.postgres(NETWORK);

    static FunctionRegistry registry;

    @BeforeAll
    static void migrate() {
        POSTGRES.start();
        FlywayMigration.migrate(NETWORK, POSTGRES);

        PGSimpleDataSource app = new PGSimpleDataSource();
        app.setURL(POSTGRES.getJdbcUrl());
        app.setUser(FlywayMigration.APP_USER);
        app.setPassword(FlywayMigration.APP_PASSWORD);
        MonobaseDb db = new MonobaseDb(JdbcClient.create(app),
                new TransactionTemplate(new DataSourceTransactionManager(app)));
        registry = new FunctionRegistry(db, Duration.ZERO);
    }

    @AfterAll
    static void stop() {
        POSTGRES.stop();
        NETWORK.close();
    }

    @Test
    void newAndChangedFunctionsAreExposedAfterMigrating(@TempDir Path tmp) throws IOException {
        assertThat(registry.find("hello")).isPresent();
        assertThat(registry.find("added_later")).isEmpty();

        // Nothing migrated: the cached list is reused.
        assertThat(registry.all()).isSameAs(registry.all());

        Path db = FlywayMigration.copyDb(tmp);
        Path file = db.resolve("functions/R__9_000_added_later.sql");
        Files.writeString(file, """
                CREATE OR REPLACE FUNCTION public.added_later()
                RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 1 $$;
                """);
        FlywayMigration.migrate(NETWORK, POSTGRES, db);

        assertThat(registry.find("added_later")).get().extracting(RpcFunction::args).isEqualTo(List.of());

        Files.writeString(file, """
                DROP FUNCTION IF EXISTS public.added_later();
                CREATE OR REPLACE FUNCTION public.added_later(amount integer)
                RETURNS integer LANGUAGE sql STABLE AS $$ SELECT amount $$;
                """);
        FlywayMigration.migrate(NETWORK, POSTGRES, db);

        assertThat(registry.find("added_later")).get()
                .extracting(fn -> fn.args().stream().map(RpcFunction.Arg::name).toList())
                .isEqualTo(List.of("amount"));
    }
}
