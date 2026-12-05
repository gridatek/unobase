package dev.unobase.demo;

import dev.unobase.starter.jobs.JobHandler;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * A code handler for background jobs (docs/jobs.md), like the Node backend's in backend-node/src/main.ts: enqueued
 * when a project is created (db/functions/R__1_080_project_jobs.sql), run as its owner, so RLS applies. A real project
 * would send an email.
 */
@Configuration
public class ProjectJobs {

    private static final Logger log = LoggerFactory.getLogger(ProjectJobs.class);

    @Bean
    JobHandler announceProject() {
        return JobHandler.of("announce_project", job -> {
            String id = job.payload().get("id").asString();
            job.db(jdbc -> jdbc.sql("SELECT name FROM private.projects WHERE id::text = ?")
                            .param(id)
                            .query(String.class)
                            .optional())
                    .ifPresent(name -> log.info("Demo: project \"{}\" created", name));
        });
    }
}
