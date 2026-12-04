package dev.monobase.starter.web;

import java.sql.SQLException;
import java.util.Map;

import dev.monobase.starter.MonobaseProperties;
import org.postgresql.util.PSQLException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Turns errors from Monobase endpoints into JSON responses.
 * PostgreSQL errors are mapped by SQLSTATE so that SQL functions can signal client errors.
 */
@RestControllerAdvice(basePackages = "dev.monobase.starter")
public class ApiExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

    private final MonobaseProperties properties;

    public ApiExceptionHandler(MonobaseProperties properties) {
        this.properties = properties;
    }

    @ExceptionHandler(ApiException.class)
    ResponseEntity<Map<String, String>> handleApi(ApiException e) {
        return body(e.status(), e.code(), e.getMessage());
    }

    @ExceptionHandler(DataAccessException.class)
    ResponseEntity<Map<String, String>> handleDatabase(DataAccessException e) {
        SQLException sql = findSqlException(e);
        String state = sql != null ? sql.getSQLState() : null;
        String message = postgresMessage(sql);

        if (state != null) {
            if (state.equals("42501")) {
                // insufficient_privilege: raised by RLS or explicitly by a function
                return body(HttpStatus.FORBIDDEN, "forbidden", message != null ? message : "Forbidden");
            }
            if (state.equals("P0001")) {
                // RAISE EXCEPTION in a SQL function
                return body(HttpStatus.BAD_REQUEST, "function_error", message);
            }
            if (state.startsWith("22") || state.startsWith("23")) {
                // data exceptions (bad input) and integrity constraint violations
                return body(HttpStatus.BAD_REQUEST, "invalid_input", message);
            }
        }
        log.error("Database error", e);
        // Dev mode shows the cause to help debugging; prod never sends internals to the client.
        String detail = properties.isDev() ? (message != null ? message : e.getMessage()) : "Internal error";
        return body(HttpStatus.INTERNAL_SERVER_ERROR, "internal_error", detail);
    }

    private static ResponseEntity<Map<String, String>> body(HttpStatus status, String code, String message) {
        return ResponseEntity.status(status).body(Map.of("error", code, "message", message == null ? "" : message));
    }

    private static SQLException findSqlException(Throwable t) {
        while (t != null) {
            if (t instanceof SQLException sql) {
                return sql;
            }
            t = t.getCause();
        }
        return null;
    }

    private static String postgresMessage(SQLException e) {
        if (e instanceof PSQLException psql && psql.getServerErrorMessage() != null) {
            return psql.getServerErrorMessage().getMessage();
        }
        return e != null ? e.getMessage() : null;
    }
}
