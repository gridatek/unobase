package dev.unobase.starter.web;

import java.util.Map;

import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * {@link ApiException} thrown by the project's own controllers (custom endpoints) becomes the usual
 * {@code {"error", "message"}} answer, like an {@code ApiError} in a Node route. Lowest precedence: a project's own
 * {@code @RestControllerAdvice} wins. The framework's controllers have {@link ApiExceptionHandler}.
 */
@RestControllerAdvice
@Order(Ordered.LOWEST_PRECEDENCE)
public class ProjectApiExceptionHandler {

    @ExceptionHandler(ApiException.class)
    ResponseEntity<Map<String, String>> handleApi(ApiException e) {
        return ApiExceptionHandler.body(e.status(), e.code(), e.getMessage());
    }
}
