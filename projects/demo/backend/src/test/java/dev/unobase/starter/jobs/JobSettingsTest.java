package dev.unobase.starter.jobs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;

import dev.unobase.starter.UnobaseProperties;
import org.junit.jupiter.api.Test;

/** The jobs settings and handler checks (docs/jobs.md), like the Node backend's config.test.ts. */
class JobSettingsTest {

    @Test
    void concurrencyAndRetentionHaveDefaultsAndLimits() {
        UnobaseProperties.Jobs jobs = new UnobaseProperties().getJobs();
        assertThat(jobs.getConcurrency()).isEqualTo(2);
        assertThat(jobs.getRetentionDays()).isEqualTo(7);
        jobs.setConcurrency(0);
        jobs.setRetentionDays(30);
        assertThat(jobs.getConcurrency()).isZero();
        assertThat(jobs.getRetentionDays()).isEqualTo(30);

        assertThatThrownBy(() -> jobs.setConcurrency(-1))
                .hasMessage("UB_JOBS_CONCURRENCY must be a number of jobs (0 to 100), got: -1");
        assertThatThrownBy(() -> jobs.setRetentionDays(0))
                .hasMessage("UB_JOBS_RETENTION_DAYS must be a number of days (1 to 3650), got: 0");
    }

    @Test
    void handlersNeedAValidKindEachOnce() {
        JobHandler ok = JobHandler.of("send_email", job -> { });
        assertThatThrownBy(() -> new JobWorker(null, null, 2, 7, List.of(JobHandler.of("Send-Email", job -> { }))))
                .hasMessageStartingWith("Invalid job kind: Send-Email");
        assertThatThrownBy(() -> new JobWorker(null, null, 2, 7, List.of(ok, JobHandler.of("send_email", job -> { }))))
                .hasMessage("A handler for the job kind send_email is already registered");
    }
}
