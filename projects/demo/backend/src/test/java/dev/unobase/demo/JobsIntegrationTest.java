package dev.unobase.demo;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;

import javax.sql.DataSource;

import com.zaxxer.hikari.HikariDataSource;
import dev.unobase.starter.db.UnobaseDb;
import dev.unobase.starter.jobs.Job;
import dev.unobase.starter.jobs.JobHandler;
import dev.unobase.starter.jobs.JobWorker;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.Network;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * The Java job worker (docs/jobs.md), the same cases as the Node backend's test/jobs.it.ts: SQL and code handlers, as
 * the job's identity, retries, rollback of a failed SQL handler, concurrency, several instances on one queue,
 * schedules. Real PostgreSQL (Testcontainers), migrated by Flyway with the demo's db/ folder.
 */
class JobsIntegrationTest {

    static final Network NETWORK = Network.newNetwork();
    static final PostgreSQLContainer POSTGRES = FlywayMigration.postgres(NETWORK);
    static final JobWorker.Timing FAST = new JobWorker.Timing(100, 100, 300, 10_000);

    static JdbcClient owner;
    static HikariDataSource appPool;
    static UnobaseDb db;
    static final List<HikariDataSource> pools = new ArrayList<>();
    final List<JobWorker> workers = new ArrayList<>();

    @BeforeAll
    static void startDatabase() {
        POSTGRES.start();
        FlywayMigration.migrate(NETWORK, POSTGRES);
        owner = JdbcClient.create(pool(POSTGRES.getUsername(), POSTGRES.getPassword()));
        appPool = pool(FlywayMigration.APP_USER, FlywayMigration.APP_PASSWORD);
        db = unobaseDb(appPool);
        owner.sql("""
                CREATE FUNCTION ub_jobs_handlers.test_fails(payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
                BEGIN
                    UPDATE private.projects SET name = 'changed' WHERE id = CAST(payload ->> 'id' AS uuid);
                    RAISE EXCEPTION 'test_fails always fails';
                END
                $$""").update();
    }

    @AfterAll
    static void stopDatabase() {
        pools.forEach(HikariDataSource::close);
        POSTGRES.stop();
    }

    @BeforeEach
    void emptyQueue() {
        owner.sql("DELETE FROM ub_jobs.jobs").update();
        owner.sql("DELETE FROM ub_jobs.schedules").update();
    }

    @AfterEach
    void stopWorkers() {
        workers.forEach(JobWorker::stop);
    }

    @Test
    void theDemoSqlHandlerFillsTheSummaryAsTheOwner() {
        UUID user = newUser();
        List<Job> announced = new CopyOnWriteArrayList<>();
        start(2, JobHandler.of("announce_project", announced::add));
        UUID project = createProject(user, "Background");

        waitFor("the summary", () -> summary(project) != null);
        assertThat(summary(project)).matches("^\"Background\", created on \\d{4}-\\d\\d-\\d\\d at \\d\\d:\\d\\d UTC by you\\.$");
        waitFor("the code handler", () -> announced.size() == 1);
        waitFor("both done", () -> owner.sql("SELECT count(*) FROM ub_jobs.jobs WHERE status = 'done'")
                .query(Integer.class).single() == 2);
    }

    @Test
    void aCodeHandlerGetsTheJobAndRunsAsItsUser() {
        UUID alice = newUser();
        UUID bob = newUser();
        UUID aliceProject = createProject(alice, "Alice");
        createProject(bob, "Bob");
        owner.sql("DELETE FROM ub_jobs.jobs").update(); // the demo's own jobs

        List<Job> seen = new CopyOnWriteArrayList<>();
        List<String> visible = new CopyOnWriteArrayList<>();
        start(2, JobHandler.of("inspect", job -> {
            visible.addAll(job.db(jdbc -> jdbc.sql("SELECT name || ' ' || ub_auth.user_id() FROM private.projects")
                    .query(String.class).list()));
            seen.add(job);
        }));
        long id = enqueueAs(alice, "inspect", "{\"project\": \"" + aliceProject + "\"}");

        waitFor("the handler", () -> seen.size() == 1);
        Job job = seen.get(0);
        assertThat(List.of(job.id(), job.kind(), job.payload().get("project").asString(), job.runAs(), job.userId(),
                job.attempt(), job.maxAttempts()))
                .containsExactly(id, "inspect", aliceProject.toString(), Job.RunAs.USER, alice, 1, 5);
        assertThat(visible).containsExactly("Alice " + alice);
        waitFor("done", () -> "done".equals(status(id)));
    }

    @Test
    void aFailedAttemptIsRetriedWithItsErrorKept() {
        AtomicInteger calls = new AtomicInteger();
        start(2, JobHandler.of("flaky", job -> {
            if (calls.incrementAndGet() == 1) {
                throw new IllegalStateException("first try fails");
            }
        }));
        long id = enqueueAs(null, "flaky", "{}");
        waitFor("the failure", () -> calls.get() == 1 && "pending".equals(status(id)));
        assertThat(lastError(id)).isEqualTo("first try fails");

        owner.sql("UPDATE ub_jobs.jobs SET run_at = now() WHERE id = ?").param(id).update(); // skip the 5 s wait
        waitFor("the retry", () -> "done".equals(status(id)));
        assertThat(calls.get()).isEqualTo(2);
    }

    @Test
    void aFailedSqlHandlersChangesAreRolledBack() {
        UUID user = newUser();
        UUID project = createProject(user, "Unchanged");
        owner.sql("DELETE FROM ub_jobs.jobs").update();
        start(2);
        long id = enqueueAs(user, "test_fails", "{\"id\": \"" + project + "\"}");

        waitFor("the failure", () -> lastError(id) != null);
        assertThat(status(id)).isEqualTo("pending");
        assertThat(lastError(id)).isEqualTo("test_fails always fails");
        assertThat(owner.sql("SELECT name FROM private.projects WHERE id = ?").param(project)
                .query(String.class).single()).isEqualTo("Unchanged");
    }

    @Test
    void noMoreJobsAtOnceThanTheConcurrency() {
        AtomicInteger running = new AtomicInteger();
        AtomicInteger most = new AtomicInteger();
        AtomicInteger done = new AtomicInteger();
        start(3, JobHandler.of("slow", job -> {
            most.accumulateAndGet(running.incrementAndGet(), Math::max);
            Thread.sleep(150);
            running.decrementAndGet();
            done.incrementAndGet();
        }));
        for (int i = 0; i < 10; i++) {
            enqueueAs(null, "slow", "{}");
        }
        waitFor("all jobs", () -> done.get() == 10);
        assertThat(most.get()).isEqualTo(3);
    }

    @Test
    void twoInstancesOnOneQueueRunEachJobOnce() {
        Map<Integer, Integer> runs = new ConcurrentHashMap<>();
        JobHandler count = JobHandler.of("count", job -> {
            runs.merge(job.payload().get("n").asInt(), 1, Integer::sum);
            Thread.sleep(10);
        });
        for (int i = 0; i < 2; i++) {
            // Each instance with its own pool, like two backends.
            HikariDataSource pool = pool(FlywayMigration.APP_USER, FlywayMigration.APP_PASSWORD);
            JobWorker worker = new JobWorker(unobaseDb(pool), pool, 3, 7, List.of(count), FAST);
            worker.start();
            workers.add(worker);
        }
        db.asSystem(jdbc -> jdbc.sql(
                "SELECT ub_jobs.enqueue('count', jsonb_build_object('n', n)) FROM generate_series(1, 40) n")
                .query(Long.class).list());

        waitFor("all jobs", () -> runs.size() == 40);
        sleep(200);
        assertThat(runs.values()).allMatch(n -> n == 1);
    }

    @Test
    void aDueScheduleCreatesItsJobRunAsSystem() {
        List<Job> seen = new CopyOnWriteArrayList<>();
        owner.sql("SELECT ub_jobs.schedule('test_tick', '* * * * *', 'tick', '{\"from\": \"schedule\"}')")
                .query(Object.class).list();
        owner.sql("UPDATE ub_jobs.schedules SET next_run_at = now() - interval '1 second'").update();
        start(2, JobHandler.of("tick", seen::add));

        waitFor("the scheduled job", () -> seen.size() == 1);
        assertThat(seen.get(0).runAs()).isEqualTo(Job.RunAs.SYSTEM);
        assertThat(seen.get(0).userId()).isNull();
        assertThat(seen.get(0).payload().get("from").asString()).isEqualTo("schedule");
    }

    // ---- helpers -------------------------------------------------------------------------------

    private void start(int concurrency, JobHandler... handlers) {
        JobWorker worker = new JobWorker(db, appPool, concurrency, 7, List.of(handlers), FAST);
        worker.start();
        workers.add(worker);
    }

    private static HikariDataSource pool(String user, String password) {
        HikariDataSource pool = new HikariDataSource();
        pool.setJdbcUrl(POSTGRES.getJdbcUrl());
        pool.setUsername(user);
        pool.setPassword(password);
        pool.setMaximumPoolSize(6);
        pools.add(pool);
        return pool;
    }

    private static UnobaseDb unobaseDb(DataSource dataSource) {
        return new UnobaseDb(JdbcClient.create(dataSource),
                new TransactionTemplate(new DataSourceTransactionManager(dataSource)));
    }

    private static UUID newUser() {
        UUID id = UUID.randomUUID();
        owner.sql("INSERT INTO ub_auth.users (id, email, password_hash) VALUES (?, ?, 'x')")
                .param(id).param(id + "@example.com").update();
        return id;
    }

    private static UUID createProject(UUID user, String name) {
        return db.asUser(user, jdbc -> jdbc.sql("SELECT id FROM public.create_project(?)").param(name)
                .query(UUID.class).single());
    }

    /** Enqueues as the user, or as anon when null. */
    private static long enqueueAs(UUID user, String kind, String payload) {
        return db.asUser(user, jdbc -> jdbc.sql("SELECT ub_jobs.enqueue(?, CAST(? AS jsonb))")
                .param(kind).param(payload).query(Long.class).single());
    }

    private static String summary(UUID project) {
        return nullable(owner.sql("SELECT summary FROM private.projects WHERE id = ?").param(project)
                .query(String.class).list());
    }

    private static String status(long id) {
        return owner.sql("SELECT status FROM ub_jobs.jobs WHERE id = ?").param(id).query(String.class).single();
    }

    private static String lastError(long id) {
        return nullable(owner.sql("SELECT last_error FROM ub_jobs.jobs WHERE id = ?").param(id)
                .query(String.class).list());
    }

    /** The one value of a list, possibly null. */
    private static String nullable(List<String> values) {
        return values.isEmpty() ? null : values.get(0);
    }

    private static void waitFor(String what, BooleanSupplier check) {
        long end = System.nanoTime() + Duration.ofSeconds(10).toNanos();
        while (!check.getAsBoolean()) {
            if (System.nanoTime() > end) {
                throw new AssertionError("Timed out waiting for " + what);
            }
            sleep(50);
        }
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }
}
