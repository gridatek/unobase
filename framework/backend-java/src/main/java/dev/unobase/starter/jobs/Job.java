package dev.unobase.starter.jobs;

import java.util.UUID;
import java.util.function.Function;

import dev.unobase.starter.db.UnobaseDb;
import org.springframework.jdbc.core.simple.JdbcClient;
import tools.jackson.databind.JsonNode;

/** A job being run, as a {@link JobHandler} gets it (docs/jobs.md). */
public final class Job {

    /** Who a job runs as: the user who enqueued it, anon, or the application account. */
    public enum RunAs { USER, ANON, SYSTEM }

    private final long id;
    private final String kind;
    private final JsonNode payload;
    private final RunAs runAs;
    private final UUID userId;
    private final int attempt;
    private final int maxAttempts;
    private final UnobaseDb db;

    Job(long id, String kind, JsonNode payload, RunAs runAs, UUID userId, int attempt, int maxAttempts, UnobaseDb db) {
        this.id = id;
        this.kind = kind;
        this.payload = payload;
        this.runAs = runAs;
        this.userId = userId;
        this.attempt = attempt;
        this.maxAttempts = maxAttempts;
        this.db = db;
    }

    public long id() {
        return id;
    }

    public String kind() {
        return kind;
    }

    /** The JSON given to {@code ub_jobs.enqueue()}. */
    public JsonNode payload() {
        return payload;
    }

    public RunAs runAs() {
        return runAs;
    }

    /** The user, when {@link #runAs()} is {@code USER}; otherwise null. */
    public UUID userId() {
        return userId;
    }

    /** This attempt, from 1. */
    public int attempt() {
        return attempt;
    }

    public int maxAttempts() {
        return maxAttempts;
    }

    /** Runs SQL as the job's identity, in a transaction: RLS applies as in the request that enqueued it. */
    public <T> T db(Function<JdbcClient, T> work) {
        return runAs == RunAs.SYSTEM ? db.asSystem(work) : db.asUser(userId, work);
    }

    @Override
    public String toString() {
        return "Job[" + kind + " #" + id + ", attempt " + attempt + " of " + maxAttempts + "]";
    }
}
