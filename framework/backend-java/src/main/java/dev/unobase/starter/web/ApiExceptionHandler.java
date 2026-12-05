package dev.unobase.starter.web;

import java.sql.SQLException;
import java.util.Map;

import dev.unobase.starter.UnobaseProperties;
import org.postgresql.util.PSQLException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;

/**
 * Turns errors from Unobase endpoints into JSON responses, as described by framework/spec/openapi.yaml.
 * PostgreSQL errors are mapped by SQLSTATE so that SQL functions can signal client errors.
 * Errors raised before an endpoint is chosen (unknown path, upload too large) are in {@link RequestErrorHandler}.
 */
@RestControllerAdvice(basePackages = "dev.unobase.starter")
public class ApiExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

    private final UnobaseProperties properties;

    public ApiExceptionHandler(UnobaseProperties properties) {
        this.properties = properties;
    }

    @ExceptionHandler(ApiException.class)
    ResponseEntity<Map<String, String>> handleApi(ApiException e) {
        return body(e.status(), e.code(), e.getMessage());
    }

    /** A body that isn't the expected JSON (malformed, or not an object). */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<Map<String, String>> handleUnreadable(HttpMessageNotReadableException e) {
        return body(HttpStatus.BAD_REQUEST, "invalid_body", "The request body must be a JSON object");
    }

    /** A path variable of the wrong type, such as a file id that is not a UUID. */
    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    ResponseEntity<Map<String, String>> handleTypeMismatch(MethodArgumentTypeMismatchException e) {
        return body(HttpStatus.BAD_REQUEST, "invalid_input", "Invalid " + e.getName() + ": " + e.getValue());
    }

    /** An upload without the multipart field `file`, or not multipart at all. */
    @ExceptionHandler({MissingServletRequestPartException.class, MultipartException.class})
    ResponseEntity<Map<String, String>> handleMissingFile(Exception e) {
        if (e instanceof MaxUploadSizeExceededException) {
            return tooLarge(properties.getStorage().getMaxFileSizeMb());
        }
        return body(HttpStatus.BAD_REQUEST, "missing_file", "A file is required (multipart field \"file\")");
    }

    /** 413 {@code payload_too_large}, the same message as the Node backend's. */
    public static ResponseEntity<Map<String, String>> tooLarge(int maxFileSizeMb) {
        return body(HttpStatus.CONTENT_TOO_LARGE, "payload_too_large",
                "The file is too large (at most " + maxFileSizeMb + " MB)");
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
        String detail = properties.isDevMode() ? (message != null ? message : e.getMessage()) : "Internal error";
        return body(HttpStatus.INTERNAL_SERVER_ERROR, "internal_error", detail);
    }

    static ResponseEntity<Map<String, String>> body(HttpStatus status, String code, String message) {
        // An explicit type: also written for requests that only accept text/event-stream (GET /realtime/events).
        return ResponseEntity.status(status).contentType(MediaType.APPLICATION_JSON)
                .body(Map.of("error", code, "message", message == null ? "" : message));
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
