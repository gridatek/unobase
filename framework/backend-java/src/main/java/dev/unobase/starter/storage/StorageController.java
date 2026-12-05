package dev.unobase.starter.storage;

import java.io.IOException;
import java.io.InputStream;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonProperty;
import dev.unobase.starter.UnobaseProperties;
import dev.unobase.starter.db.CurrentUser;
import dev.unobase.starter.db.UnobaseDb;
import dev.unobase.starter.web.ApiException;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.CacheControl;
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
 * File storage (docs/storage.md). Files are private to the user who uploaded them, unless uploaded as public: then
 * they go to the public store, where anyone can read them without the backend.
 *
 * <ul>
 *   <li>{@code POST /storage/files} (multipart, field {@code file}, optional field {@code public=true}): upload</li>
 *   <li>{@code GET /storage/files}: list my files</li>
 *   <li>{@code GET /storage/files/{id}}: download one of my files</li>
 *   <li>{@code DELETE /storage/files/{id}}: delete one of my files</li>
 *   <li>{@code GET /storage/public/{id}}: a public file, for anyone (open): for local storage, which has no web
 *       address</li>
 * </ul>
 * Another user's file answers 404, so its existence is not revealed.
 */
@RestController
public class StorageController {

    /** Selected for a {@link FileRow}. */
    private static final String COLUMNS = "id, name, path, size, content_type, public, created_at";

    private final UnobaseDb db;
    private final FileStore store;
    private final FileStore publicStore;
    private final UnobaseProperties.Storage limits;

    public StorageController(UnobaseDb db, FileStore store, PublicFileStore publicStore,
                             UnobaseProperties properties) {
        this.db = db;
        this.store = store;
        this.publicStore = publicStore.store();
        this.limits = properties.getStorage();
    }

    public record StoredFile(UUID id, String name, long size, String contentType,
                             @JsonProperty("public") boolean isPublic, OffsetDateTime createdAt) {
    }

    @PostMapping("/storage/files")
    public ResponseEntity<StoredFile> upload(@RequestParam("file") MultipartFile file,
                                             @RequestParam(name = "public", required = false) String publicField)
            throws IOException {
        UUID owner = currentUserId();
        if (file.isEmpty()) {
            throw ApiException.badRequest("empty_file", "The file is empty");
        }
        if (file.getSize() > limits.getMaxFileSizeMb() * 1024L * 1024L) {
            throw new ApiException(HttpStatus.CONTENT_TOO_LARGE, "payload_too_large",
                    "The file is too large (at most " + limits.getMaxFileSizeMb() + " MB)");
        }
        String contentType = file.getContentType() == null
                ? MediaType.APPLICATION_OCTET_STREAM_VALUE : file.getContentType();
        checkType(contentType, limits.getAllowedTypes());
        boolean isPublic = publicField(publicField);
        FileStore target = isPublic ? publicStore : store;
        UUID id = UUID.randomUUID();
        String key = id.toString();
        String name = file.getOriginalFilename() == null || file.getOriginalFilename().isBlank()
                ? key : file.getOriginalFilename();

        try (InputStream in = file.getInputStream()) {
            target.put(key, in, file.getSize(), contentType);
        }
        try {
            FileRow stored = db.asSystem(jdbc -> jdbc.sql("""
                            INSERT INTO storage.files (id, owner_id, name, path, size, content_type, public)
                            VALUES (:id, :owner, :name, :path, :size, :contentType, :public)
                            RETURNING\s""" + COLUMNS)
                    .param("id", id)
                    .param("owner", owner)
                    .param("name", name)
                    .param("path", key)
                    .param("size", file.getSize())
                    .param("contentType", contentType)
                    .param("public", isPublic)
                    .query((rs, i) -> fileRow(rs))
                    .single());
            return ResponseEntity.status(HttpStatus.CREATED).body(stored.view());
        } catch (RuntimeException e) {
            target.delete(key);
            throw e;
        }
    }

    @GetMapping("/storage/files")
    public List<StoredFile> list() {
        UUID owner = currentUserId();
        return db.asSystem(jdbc -> jdbc.sql("SELECT " + COLUMNS
                        + " FROM storage.files WHERE owner_id = :owner ORDER BY created_at DESC")
                .param("owner", owner)
                .query((rs, i) -> fileRow(rs).view())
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
                .body(new InputStreamResource(storeOf(row).get(row.path())));
    }

    /**
     * Open (UnobaseAutoConfiguration's security rules). Shown in pages ({@code <img src>}), from the backend's
     * origin: cached for a day (a file never changes; a deleted one may still be seen until then), never sniffed as
     * another type, and sandboxed, so an uploaded HTML or SVG file can't run scripts there. Like the Node backend's.
     */
    @GetMapping("/storage/public/{id}")
    public ResponseEntity<InputStreamResource> publicFile(@PathVariable String id) throws IOException {
        UUID uuid;
        try {
            uuid = UUID.fromString(id);
        } catch (IllegalArgumentException e) {
            throw ApiException.notFound("File not found");
        }
        FileRow row = db.asSystem(jdbc -> jdbc.sql("SELECT " + COLUMNS + " FROM storage.files WHERE id = :id AND public")
                        .param("id", uuid)
                        .query((rs, i) -> fileRow(rs))
                        .optional())
                .orElseThrow(() -> ApiException.notFound("File not found"));
        return ResponseEntity.ok()
                .contentType(mediaType(row.contentType()))
                .contentLength(row.size())
                .cacheControl(CacheControl.maxAge(java.time.Duration.ofDays(1)).cachePublic())
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
                .body(new InputStreamResource(publicStore.get(row.path())));
    }

    @DeleteMapping("/storage/files/{id}")
    public ResponseEntity<Void> delete(@PathVariable UUID id) throws IOException {
        FileRow row = findOwned(id).orElseThrow(() -> ApiException.notFound("File not found"));
        db.asSystem(jdbc -> jdbc.sql("DELETE FROM storage.files WHERE id = :id").param("id", id).update());
        storeOf(row).delete(row.path());
        return ResponseEntity.noContent().build();
    }

    private FileStore storeOf(FileRow row) {
        return row.isPublic() ? publicStore : store;
    }

    private Optional<FileRow> findOwned(UUID id) {
        UUID owner = currentUserId();
        return db.asSystem(jdbc -> jdbc.sql("SELECT " + COLUMNS
                        + " FROM storage.files WHERE id = :id AND owner_id = :owner")
                .param("id", id)
                .param("owner", owner)
                .query((rs, i) -> fileRow(rs))
                .optional());
    }

    /** {@code image/png; x=y} is accepted by {@code image/png} or {@code image/*}; an empty list accepts any type. */
    public static boolean isAllowedType(String contentType, List<String> allowed) {
        String type = baseType(contentType);
        return allowed.isEmpty() || allowed.stream().anyMatch(entry -> entry.equals(type)
                || (entry.endsWith("/*") && type.startsWith(entry.substring(0, entry.length() - 1))));
    }

    /** Refuses a content type that UB_STORAGE_ALLOWED_TYPES doesn't list: 415 {@code unsupported_type}. */
    private static void checkType(String contentType, List<String> allowed) {
        if (!isAllowedType(contentType, allowed)) {
            throw new ApiException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "unsupported_type", "Files of type "
                    + baseType(contentType) + " are not accepted (accepted: " + String.join(", ", allowed) + ")");
        }
    }

    private static String baseType(String contentType) {
        return contentType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
    }

    /** The multipart field {@code public}: absent (private), {@code true} or {@code false}. */
    private static boolean publicField(String value) {
        if (value == null || value.equals("false")) {
            return false;
        }
        if (value.equals("true")) {
            return true;
        }
        throw ApiException.badRequest("invalid_input", "The field \"public\" must be true or false");
    }

    private static FileRow fileRow(ResultSet rs) throws SQLException {
        return new FileRow(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("path"),
                rs.getLong("size"), rs.getString("content_type"), rs.getBoolean("public"),
                rs.getObject("created_at", OffsetDateTime.class));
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

    private record FileRow(UUID id, String name, String path, long size, String contentType, boolean isPublic,
                           OffsetDateTime createdAt) {
        StoredFile view() {
            return new StoredFile(id, name, size, contentType, isPublic, createdAt);
        }
    }
}
