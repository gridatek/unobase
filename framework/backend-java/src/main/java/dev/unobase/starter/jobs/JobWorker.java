package dev.unobase.starter.jobs;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;

import javax.sql.DataSource;

import dev.unobase.starter.db.UnobaseDb;
import org.postgresql.PGConnection;
import org.postgresql.util.PSQLException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.SmartLifecycle;
import org.springframework.core.NestedExceptionUtils;
import tools.jackson.databind.json.JsonMapper;

/**
 * Runs background jobs on this backend instance (jobs/worker.ts in the Node backend), docs/jobs.md:
 *
 * <ul>
 *   <li>claims due jobs with {@code ub_jobs.claim()} (SKIP LOCKED: instances never take the same job), up to the
 *       concurrency, each run on a virtual thread;</li>
 *   <li>woken by {@code ub_jobs.enqueue()} at commit (LISTEN on a dedicated connection), and checks every second for
 *       later and retried jobs;</li>
 *   <li>runs a job with its code handler ({@link JobHandler} beans), or else its SQL handler
 *       {@code ub_jobs_handlers.<kind>(jsonb)}, as the job's identity; a SQL handler's changes are kept in one
 *       transaction with marking the job done;</li>
 *   <li>creates the jobs of due schedules every 5 seconds, and deletes old finished jobs every hour.</li>
 * </ul>
 */
public class JobWorker implements SmartLifecycle {

    /** The notification {@code ub_jobs.enqueue()} sends at commit (it carries no data). */
    public static final String CHANNEL = "unobase_jobs";
    private static final Pattern KIND = Pattern.compile("^[a-z][a-z0-9_]{0,62}$");
    private static final long CLEANUP_MILLIS = 60 * 60 * 1000;
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final Logger log = LoggerFactory.getLogger(JobWorker.class);

    /** Timings, shorter in tests. */
    public record Timing(long pollMillis, long scheduleMillis, int leaseSeconds, long stopTimeoutMillis) {
        public static final Timing DEFAULT = new Timing(1000, 5000, 300, 10_000);
    }

    /** The job is no longer this attempt's: its lease ended and another instance took it. */
    private static final class LeaseLost extends RuntimeException {
        LeaseLost() {
            super(null, null, false, false);
        }
    }

    private final UnobaseDb db;
    private final DataSource dataSource;
    private final int concurrency;
    private final int retentionDays;
    private final Timing timing;
    private final Map<String, JobHandler> handlers = new HashMap<>();
    private final String kinds;
    private final AtomicInteger runningJobs = new AtomicInteger();
    private volatile boolean running;
    private volatile boolean enabled;
    private Thread listener;
    private ExecutorService executor;

    public JobWorker(UnobaseDb db, DataSource dataSource, int concurrency, int retentionDays,
                     List<JobHandler> handlers) {
        this(db, dataSource, concurrency, retentionDays, handlers, Timing.DEFAULT);
    }

    public JobWorker(UnobaseDb db, DataSource dataSource, int concurrency, int retentionDays,
                     List<JobHandler> handlers, Timing timing) {
        this.db = db;
        this.dataSource = dataSource;
        this.concurrency = concurrency;
        this.retentionDays = retentionDays;
        this.timing = timing;
        for (JobHandler handler : handlers) {
            if (!KIND.matcher(handler.kind()).matches()) {
                throw new IllegalArgumentException("Invalid job kind: " + handler.kind()
                        + " (lowercase letters, digits and _, starting with a letter)");
            }
            if (this.handlers.putIfAbsent(handler.kind(), handler) != null) {
                throw new IllegalArgumentException(
                        "A handler for the job kind " + handler.kind() + " is already registered");
            }
        }
        // Valid kinds contain no comma: passed as one text, split by string_to_array.
        this.kinds = String.join(",", this.handlers.keySet());
    }

    /** False when the database has no {@code ub_jobs.jobs} table (no jobs migration). */
    public boolean isEnabled() {
        return enabled;
    }

    /** The jobs running now on this instance. */
    public int runningCount() {
        return runningJobs.get();
    }

    @Override
    public void start() {
        Boolean found = db.asSystem(jdbc -> jdbc.sql("SELECT to_regclass('ub_jobs.jobs') IS NOT NULL")
                .query(Boolean.class).single());
        running = true;
        if (!Boolean.TRUE.equals(found)) {
            log.warn("Unobase: jobs are off: no ub_jobs.jobs table (see docs/jobs.md)");
            return;
        }
        enabled = true;
        if (concurrency == 0) {
            log.info("Unobase: jobs: this instance runs none (UB_JOBS_CONCURRENCY=0)");
            return;
        }
        executor = Executors.newThreadPerTaskExecutor(Thread.ofVirtual().name("unobase-job-", 1).factory());
        listener = Thread.ofPlatform().name("unobase-jobs").daemon().start(this::listen);
    }

    /** Stops taking jobs, and waits for running ones (at most 10 seconds; then their lease lets others retry). */
    @Override
    public void stop() {
        running = false;
        if (listener != null) {
            listener.interrupt();
            join(listener);
            listener = null;
        }
        if (executor != null) {
            executor.shutdown();
            try {
                executor.awaitTermination(timing.stopTimeoutMillis(), TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            executor = null;
        }
    }

    @Override
    public boolean isRunning() {
        return running;
    }

    /** Creates the jobs of due schedules. Returns how many. */
    public int enqueueDue() {
        return db.asSystem(jdbc -> jdbc.sql("SELECT ub_jobs.enqueue_due()").query(Integer.class).single());
    }

    /** Deletes finished jobs older than the retention. Returns how many. */
    public int cleanup() {
        return db.asSystem(jdbc -> jdbc.sql("SELECT ub_jobs.cleanup(?)").param(retentionDays)
                .query(Integer.class).single());
    }

    /** The listener thread: waits for a NOTIFY at most {@code pollMillis}, then fills the free slots. */
    private void listen() {
        long lastSchedule = 0;
        long lastCleanup = System.currentTimeMillis();
        Connection connection = null;
        while (running) {
            try {
                if (connection == null) {
                    connection = dataSource.getConnection();
                    connection.setAutoCommit(true);
                    try (Statement statement = connection.createStatement()) {
                        statement.execute("LISTEN " + CHANNEL);
                    }
                }
                if (System.currentTimeMillis() - lastSchedule >= timing.scheduleMillis()) {
                    lastSchedule = System.currentTimeMillis();
                    enqueueDue();
                }
                if (System.currentTimeMillis() - lastCleanup > CLEANUP_MILLIS) {
                    lastCleanup = System.currentTimeMillis();
                    cleanup();
                }
                fill();
                connection.unwrap(PGConnection.class).getNotifications((int) timing.pollMillis());
            } catch (SQLException | RuntimeException e) {
                if (!running) {
                    break;
                }
                log.warn("Unobase: jobs: {}", e.toString());
                connection = closeQuietly(connection);
                try {
                    Thread.sleep(timing.pollMillis());
                } catch (InterruptedException interrupted) {
                    break;
                }
            }
        }
        closeQuietly(connection);
    }

    /** Claims due jobs for the free slots and starts them. */
    private synchronized void fill() {
        while (running) {
            int free = concurrency - runningJobs.get();
            if (free <= 0) {
                return;
            }
            List<Job> jobs = db.asSystem(jdbc -> jdbc.sql("""
                            SELECT id, kind, CAST(payload AS text) AS payload, run_as, CAST(user_id AS text) AS user_id,
                                   attempts, max_attempts
                            FROM ub_jobs.claim(string_to_array(?, ','), ?, ?) ORDER BY run_at, id""")
                    .param(kinds).param(free).param(timing.leaseSeconds())
                    .query((rs, i) -> new Job(
                            rs.getLong("id"),
                            rs.getString("kind"),
                            JSON.readTree(rs.getString("payload")),
                            Job.RunAs.valueOf(rs.getString("run_as").toUpperCase(Locale.ROOT)),
                            rs.getString("user_id") == null ? null : UUID.fromString(rs.getString("user_id")),
                            rs.getInt("attempts"),
                            rs.getInt("max_attempts"),
                            db))
                    .list());
            for (Job job : jobs) {
                runningJobs.incrementAndGet();
                executor.execute(() -> {
                    try {
                        run(job);
                    } finally {
                        runningJobs.decrementAndGet();
                    }
                    // A slot is free: take the next job now rather than at the next poll.
                    if (running) {
                        try {
                            fill();
                        } catch (RuntimeException e) {
                            log.warn("Unobase: jobs: {}", e.toString());
                        }
                    }
                });
            }
            if (jobs.size() < free) {
                return;
            }
        }
    }

    private void run(Job job) {
        JobHandler handler = handlers.get(job.kind());
        try {
            if (handler != null) {
                handler.run(job);
                Boolean done = db.asSystem(jdbc -> jdbc.sql("SELECT ub_jobs.finish(?, ?)")
                        .param(job.id()).param(job.attempt()).query(Boolean.class).single());
                if (!Boolean.TRUE.equals(done)) {
                    throw new LeaseLost();
                }
            } else {
                runSql(job);
            }
        } catch (LeaseLost e) {
            log.warn("Unobase: job {} #{} finished after its lease ended: another instance took it again",
                    job.kind(), job.id());
        } catch (Exception e) {
            String message = message(e);
            String status = null;
            try {
                // Null when the job isn't this attempt's anymore.
                List<String> result = db.asSystem(jdbc -> jdbc.sql("SELECT ub_jobs.fail(?, ?, ?)")
                        .param(job.id()).param(job.attempt()).param(message)
                        .query(String.class).list());
                status = result.isEmpty() ? null : result.get(0);
            } catch (RuntimeException failed) {
                log.warn("Unobase: jobs: {}", failed.toString());
            }
            log.warn("Unobase: job {} #{} failed (attempt {} of {}, {}): {}", job.kind(), job.id(), job.attempt(),
                    job.maxAttempts(), "failed".equals(status) ? "no attempt left" : "will retry", message);
        }
    }

    /** A SQL handler: its changes and marking the job done, in one transaction as the job's identity. */
    private void runSql(Job job) {
        job.db(jdbc -> {
            // The kind matches KIND (checked by the table): a safe identifier.
            jdbc.sql("SELECT ub_jobs_handlers." + job.kind() + "(CAST(? AS jsonb))")
                    .param(job.payload().toString())
                    .query(rs -> { });
            jdbc.sql("RESET ROLE").update();
            Boolean done = jdbc.sql("SELECT ub_jobs.finish(?, ?)")
                    .param(job.id()).param(job.attempt()).query(Boolean.class).single();
            if (!Boolean.TRUE.equals(done)) {
                throw new LeaseLost(); // rolls the handler's changes back
            }
            return null;
        });
    }

    /** The database's own message for SQL errors (as in the Node backend), else the exception's. */
    private static String message(Exception e) {
        Throwable cause = NestedExceptionUtils.getMostSpecificCause(e);
        if (cause instanceof PSQLException psql && psql.getServerErrorMessage() != null
                && psql.getServerErrorMessage().getMessage() != null) {
            return psql.getServerErrorMessage().getMessage();
        }
        return cause.getMessage() != null ? cause.getMessage() : cause.toString();
    }

    private static void join(Thread thread) {
        try {
            thread.join(5000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static Connection closeQuietly(Connection connection) {
        if (connection != null) {
            try {
                try (Statement statement = connection.createStatement()) {
                    statement.execute("UNLISTEN *"); // it goes back to the pool
                }
                connection.close();
            } catch (SQLException ignored) {
                // closing anyway
            }
        }
        return null;
    }
}
