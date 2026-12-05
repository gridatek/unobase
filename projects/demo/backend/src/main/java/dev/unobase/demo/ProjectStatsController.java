package dev.unobase.demo;

import java.util.Map;

import dev.unobase.starter.db.UnobaseDb;
import dev.unobase.starter.web.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

/**
 * Examples of custom endpoints written in Java, described in projects/demo/api/openapi.yaml (docs/openapi.md, "Custom
 * endpoints"), like the Node backend's routes in backend-node/src/main.ts.
 * Database work runs as the current user, so RLS applies here too: only the user's projects are seen.
 * Custom endpoints require a logged-in user by default.
 */
@RestController
public class ProjectStatsController {

    private final UnobaseDb db;

    public ProjectStatsController(UnobaseDb db) {
        this.db = db;
    }

    @GetMapping("/custom/project-stats")
    public Map<String, Long> stats() {
        long count = db.asCurrentUser(jdbc -> jdbc.sql("SELECT count(*) FROM private.projects")
                .query(Long.class)
                .single());
        return Map.of("projectCount", count);
    }

    /** A path parameter. Another user's project is invisible (RLS): the same 404 as a project that doesn't exist. */
    @GetMapping("/custom/projects/{id}")
    public Map<String, Object> project(@PathVariable String id) {
        return db.asCurrentUser(jdbc -> jdbc.sql("SELECT id::text AS id, name FROM private.projects WHERE id::text = ?")
                .param(id)
                .query((rs, i) -> Map.<String, Object>of("id", rs.getString("id"), "name", rs.getString("name")))
                .optional())
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "not_found", "No such project"));
    }
}
