package dev.monobase.demo;

import java.util.Map;

import dev.monobase.starter.db.MonobaseDb;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Example of a custom endpoint written in Java.
 * Database work runs as the current user, so RLS applies here too: the count only includes the user's projects.
 * Custom endpoints require a logged-in user by default.
 */
@RestController
public class ProjectStatsController {

    private final MonobaseDb db;

    public ProjectStatsController(MonobaseDb db) {
        this.db = db;
    }

    @GetMapping("/custom/project-stats")
    public Map<String, Long> stats() {
        long count = db.asCurrentUser(jdbc -> jdbc.sql("SELECT count(*) FROM private.projects")
                .query(Long.class)
                .single());
        return Map.of("projectCount", count);
    }
}
