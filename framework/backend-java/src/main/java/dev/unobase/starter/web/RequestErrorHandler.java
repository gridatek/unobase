package dev.unobase.starter.web;

import java.util.Map;

import dev.unobase.starter.UnobaseProperties;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * Errors raised before any endpoint is chosen, so they have no controller and {@link ApiExceptionHandler} (limited to
 * Unobase's controllers) can't see them. Answered in the same JSON as every other error (framework/spec/openapi.yaml).
 * Lowest precedence: a project's own advice wins.
 */
@RestControllerAdvice
@Order(Ordered.LOWEST_PRECEDENCE)
public class RequestErrorHandler {

    private final UnobaseProperties properties;

    public RequestErrorHandler(UnobaseProperties properties) {
        this.properties = properties;
    }

    /** No endpoint for this path. */
    @ExceptionHandler(NoResourceFoundException.class)
    ResponseEntity<Map<String, String>> handleNotFound(NoResourceFoundException e) {
        return ApiExceptionHandler.body(HttpStatus.NOT_FOUND, "not_found", "Not found");
    }

    /** An upload over UB_STORAGE_MAX_FILE_SIZE_MB (UnobaseAutoConfiguration#unobaseMultipartConfig). */
    @ExceptionHandler(MaxUploadSizeExceededException.class)
    ResponseEntity<Map<String, String>> handleTooLarge(MaxUploadSizeExceededException e) {
        return ApiExceptionHandler.tooLarge(properties.getStorage().getMaxFileSizeMb());
    }
}
