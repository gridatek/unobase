package dev.unobase.starter.jobs;

/**
 * The code handler of one kind of background job (docs/jobs.md): declare it as a bean. It wins over a SQL handler
 * {@code ub_jobs_handlers.<kind>(jsonb)} of the same name.
 *
 * <pre>{@code
 * @Bean
 * JobHandler sendWelcomeEmail(Mailer mailer) {
 *     return JobHandler.of("send_welcome_email", job -> mailer.send(...));
 * }
 * }</pre>
 *
 * Code handlers run at least once: make them safe to repeat where it matters.
 */
public interface JobHandler {

    /** The kind of job it runs, as given to {@code ub_jobs.enqueue()}. */
    String kind();

    /** Runs one job. Throw to fail the attempt (it is retried). */
    void run(Job job) throws Exception;

    /** A handler from a lambda. */
    static JobHandler of(String kind, Body body) {
        return new JobHandler() {
            @Override
            public String kind() {
                return kind;
            }

            @Override
            public void run(Job job) throws Exception {
                body.run(job);
            }
        };
    }

    /** The body of a handler made with {@link #of}. */
    @FunctionalInterface
    interface Body {
        void run(Job job) throws Exception;
    }
}
