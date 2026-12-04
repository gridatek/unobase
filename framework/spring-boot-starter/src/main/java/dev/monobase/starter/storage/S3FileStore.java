package dev.monobase.starter.storage;

import java.io.InputStream;
import java.net.URI;

import dev.monobase.starter.MonobaseProperties;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.http.urlconnection.UrlConnectionHttpClient;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3ClientBuilder;

/**
 * Stores files in S3-compatible storage (Cloudflare R2, AWS S3, MinIO...).
 */
public class S3FileStore implements FileStore, AutoCloseable {

    private final S3Client s3;
    private final String bucket;

    public S3FileStore(MonobaseProperties.Storage.S3 config) {
        if (config.getBucket() == null || config.getBucket().isBlank()) {
            throw new IllegalStateException("monobase.storage.s3.bucket is required when monobase.storage.type=s3");
        }
        S3ClientBuilder builder = S3Client.builder()
                .region(Region.of(config.getRegion()))
                .forcePathStyle(config.isPathStyle())
                .httpClientBuilder(UrlConnectionHttpClient.builder());
        if (config.getEndpoint() != null && !config.getEndpoint().isBlank()) {
            builder.endpointOverride(URI.create(config.getEndpoint()));
        }
        if (config.getAccessKey() != null && !config.getAccessKey().isBlank()) {
            builder.credentialsProvider(StaticCredentialsProvider.create(
                    AwsBasicCredentials.create(config.getAccessKey(), config.getSecretKey())));
        }
        this.s3 = builder.build();
        this.bucket = config.getBucket();
    }

    @Override
    public void put(String key, InputStream content, long size, String contentType) {
        s3.putObject(b -> b.bucket(bucket).key(key).contentType(contentType), RequestBody.fromInputStream(content, size));
    }

    @Override
    public InputStream get(String key) {
        return s3.getObject(b -> b.bucket(bucket).key(key));
    }

    @Override
    public void delete(String key) {
        s3.deleteObject(b -> b.bucket(bucket).key(key));
    }

    @Override
    public void close() {
        s3.close();
    }
}
