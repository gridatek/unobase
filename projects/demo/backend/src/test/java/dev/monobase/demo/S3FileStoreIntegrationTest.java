package dev.monobase.demo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

import dev.monobase.starter.MonobaseProperties;
import dev.monobase.starter.storage.S3FileStore;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;

/**
 * Tests the S3 storage code against a real S3-compatible server (RustFS), not a mock.
 */
class S3FileStoreIntegrationTest {

    private static final String ACCESS_KEY = "test_access_key";
    private static final String SECRET_KEY = "test_secret_key_123";

    static final GenericContainer<?> RUSTFS = new GenericContainer<>("rustfs/rustfs:1.0.7")
            .withEnv("RUSTFS_ACCESS_KEY", ACCESS_KEY)
            .withEnv("RUSTFS_SECRET_KEY", SECRET_KEY)
            .withExposedPorts(9000)
            .waitingFor(Wait.forHttp("/health").forPort(9000).forStatusCode(200));

    private static S3FileStore store;

    @BeforeAll
    static void start() {
        RUSTFS.start();
        MonobaseProperties.Storage.S3 config = new MonobaseProperties.Storage.S3();
        config.setEndpoint("http://" + RUSTFS.getHost() + ":" + RUSTFS.getMappedPort(9000));
        config.setRegion("us-east-1");
        config.setBucket("test-bucket");
        config.setAccessKey(ACCESS_KEY);
        config.setSecretKey(SECRET_KEY);
        config.setCreateBucket(true);
        store = new S3FileStore(config);
    }

    @AfterAll
    static void stop() {
        if (store != null) {
            store.close();
        }
        RUSTFS.stop();
    }

    @Test
    void putGetAndDeleteAFile() throws Exception {
        String key = UUID.randomUUID().toString();
        byte[] content = "hello from S3".getBytes(StandardCharsets.UTF_8);

        store.put(key, new ByteArrayInputStream(content), content.length, "text/plain");

        try (InputStream in = store.get(key)) {
            assertThat(in.readAllBytes()).isEqualTo(content);
        }

        store.delete(key);
        assertThatThrownBy(() -> store.get(key).close()).isInstanceOf(NoSuchKeyException.class);
    }

    @Test
    void storesBinaryFiles() throws Exception {
        String key = UUID.randomUUID().toString();
        byte[] content = new byte[256 * 1024];
        new java.util.Random(42).nextBytes(content);

        store.put(key, new ByteArrayInputStream(content), content.length, "application/octet-stream");

        try (InputStream in = store.get(key)) {
            assertThat(in.readAllBytes()).isEqualTo(content);
        }
        store.delete(key);
    }
}
