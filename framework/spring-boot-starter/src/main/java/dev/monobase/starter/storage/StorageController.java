package dev.monobase.starter.storage;

import java.io.IOException;
import java.io.InputStream;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import dev.monobase.starter.db.CurrentUser;
import dev.monobase.starter.db.MonobaseDb;
import dev.monobase.starter.web.ApiException;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * Private file storage: each file is accessible only by the user who uploaded it.
 *
 * <ul>
 *   <li>{@code POST /storage/files} (multipart, field {@code file}): upload</li>
 *   <li>{@code GET /storage/files}: list my files</li>
 *   <li>{@code GET /storage/files/{id}}: download</li>
 *   <li>{@code DELETE /storage/files/{id}}: delete</li>
 * </ul>
 * Another user's file answers 404, so its existence is not revealed.
 */
@RestController
public class StorageController {

    private final MonobaseDb db;
    private final FileStore store;

    public StorageController(MonobaseDb db, FileStore store) {
        this.db = db;
        this.store = store;
    }

    public record StoredFile(UUID id, String name, long size, String contentType, OffsetDateTime createdAt) {
    }

    @PostMapping("/storage/files")
    public ResponseEntity<StoredFile> upload(@RequestParam("file") MultipartFile file) throws IOException {
        UUID owner = currentUserId();
        if (file.isEmpty()) {
            throw ApiException.badRequest("empty_file", "The file is empty");
        }
        UUID id = UUID.randomUUID();
        String key = id.toString();
        String name = file.getOriginalFilename() == null || file.getOriginalFilename().isBlank()
                ? key : file.getOriginalFilename();
        String contentType = file.getContentType() == null
                ? MediaType.APPLICATION_OCTET_STREAM_VALUE : file.getContentType();

        try (InputStream in = file.getInputStream()) {
            store.put(key, in, file.getSize(), contentType);
        }
        try {
            StoredFile stored = db.asSystem(jdbc -> jdbc.sql("""
                            INSERT INTO storage.files (id, owner_id, name, path, size, content_type)
                            VALUES (:id, :owner, :name, :path, :size, :contentType)
                            RETURNING id, name, size, content_type, created_at
                            """)
                    .param("id", id)
                    .param("owner", owner)
                    .param("name", name)
                    .param("path", key)
                    .param("size", file.getSize())
                    .param("contentType", contentType)
                    .query((rs, i) -> new StoredFile(rs.getObject("id", UUID.class), rs.getString("name"),
                            rs.getLong("size"), rs.getString("content_type"),
                            rs.getObject("created_at", OffsetDateTime.class)))
                    .single());
            return ResponseEntity.status(HttpStatus.CREATED).body(stored);
        } catch (RuntimeException e) {
            store.delete(key);
            throw e;
        }
    }

    @GetMapping("/storage/files")
    public List<StoredFile> list() {
        UUID owner = currentUserId();
        return db.asSystem(jdbc -> jdbc.sql("""
                        SELECT id, name, size, content_type, created_at
                        FROM storage.files WHERE owner_id = :owner
                        ORDER BY created_at DESC
                        """)
                .param("owner", owner)
                .query((rs, i) -> new StoredFile(rs.getObject("id", UUID.class), rs.getString("name"),
                        rs.getLong("size"), rs.getString("content_type"),
                        rs.getObject("created_at", OffsetDateTime.class)))
                .list());
    }

    @GetMapping("/storage/files/{id}")
    public ResponseEntity<InputStreamResource> download(@PathVariable UUID id) throws IOException {
        FileRow row = findOwned(id).orElseThrow(() -> ApiException.notFound("File not found"));
        return ResponseEntity.ok()
                .contentType(mediaType(row.contentType()))
                .contentLength(row.size())
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment().filename(row.name()).build().toString())
                .body(new InputStreamResource(store.get(row.path())));
    }

    @DeleteMapping("/storage/files/{id}")
    public ResponseEntity<Void> delete(@PathVariable UUID id) throws IOException {
        FileRow row = findOwned(id).orElseThrow(() -> ApiException.notFound("File not found"));
        db.asSystem(jdbc -> jdbc.sql("DELETE FROM storage.files WHERE id = :id").param("id", id).update());
        store.delete(row.path());
        return ResponseEntity.noContent().build();
    }

    private Optional<FileRow> findOwned(UUID id) {
        UUID owner = currentUserId();
        return db.asSystem(jdbc -> jdbc.sql("""
                        SELECT name, path, size, content_type
                        FROM storage.files WHERE id = :id AND owner_id = :owner
                        """)
                .param("id", id)
                .param("owner", owner)
                .query((rs, i) -> new FileRow(rs.getString("name"), rs.getString("path"), rs.getLong("size"),
                        rs.getString("content_type")))
                .optional());
    }

    private static MediaType mediaType(String value) {
        try {
            return MediaType.parseMediaType(value);
        } catch (RuntimeException e) {
            return MediaType.APPLICATION_OCTET_STREAM;
        }
    }

    private static UUID currentUserId() {
        return CurrentUser.get()
                .map(CurrentUser::id)
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "unauthorized", "Not logged in"));
    }

    private record FileRow(String name, String path, long size, String contentType) {
    }
}
