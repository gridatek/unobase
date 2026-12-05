package dev.unobase.starter.storage;

import java.io.InputStream;
import java.net.URI;

import dev.unobase.starter.UnobaseProperties;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.http.urlconnection.UrlConnectionHttpClient;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3ClientBuilder;
import software.amazon.awssdk.services.s3.model.NoSuchBucketException;
import software.amazon.awssdk.services.s3.model.S3Exception;

/**
 * Stores files in S3-compatible storage (Cloudflare R2, AWS S3, RustFS...).
 *
 * <p>With {@code unobase.storage.s3.create-bucket=true} (useful in development and CI), the bucket is created
 * on first use if it does not exist.
 */
public class S3FileStore implements FileStore, AutoCloseable {

    private final S3Client s3;
    private final String bucket;
    private final boolean createBucket;
    private volatile boolean bucketReady;

    private final boolean publicRead;

    public S3FileStore(UnobaseProperties.Storage.S3 config) {
        this(config, config.getBucket(), false);
    }

    /**
     * A store on {@code bucket}. With {@code publicRead}, a bucket it creates ({@code createBucket}, development and
     * CI) gets a policy that lets anyone read its files: the public bucket (docs/storage.md).
     */
    public S3FileStore(UnobaseProperties.Storage.S3 config, String bucket, boolean publicRead) {
        if (bucket == null || bucket.isBlank()) {
            throw new IllegalStateException("unobase.storage.s3.bucket is required when unobase.storage.type=s3");
        }
        S3ClientBuilder builder = S3Client.builder()
                .region(Region.of(config.getRegion()))
                .forcePathStyle(config.isPathStyle())
                // Only send checksums when the S3 API requires them: works with S3-compatible servers.
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
                .httpClientBuilder(UrlConnectionHttpClient.builder());
        if (config.getEndpoint() != null && !config.getEndpoint().isBlank()) {
            builder.endpointOverride(URI.create(config.getEndpoint()));
        }
        if (config.getAccessKey() != null && !config.getAccessKey().isBlank()) {
            builder.credentialsProvider(StaticCredentialsProvider.create(
                    AwsBasicCredentials.create(config.getAccessKey(), config.getSecretKey())));
        }
        this.s3 = builder.build();
        this.bucket = bucket;
        this.publicRead = publicRead;
        this.createBucket = config.isCreateBucket();
        this.bucketReady = !createBucket;
    }

    public String bucket() {
        return bucket;
    }

    @Override
    public void put(String key, InputStream content, long size, String contentType) {
        ensureBucket();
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

    private void create() {
        s3.createBucket(b -> b.bucket(bucket));
        if (publicRead) {
            s3.putBucketPolicy(b -> b.bucket(bucket).policy(publicReadPolicy(bucket)));
        }
    }

    /** Anyone may read the bucket's files (GetObject), nothing else. */
    public static String publicReadPolicy(String bucket) {
        return "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"AWS\":[\"*\"]},"
                + "\"Action\":[\"s3:GetObject\"],\"Resource\":[\"arn:aws:s3:::" + bucket + "/*\"]}]}";
    }

    @Override
    public void close() {
        s3.close();
    }

    private void ensureBucket() {
        if (bucketReady) {
            return;
        }
        synchronized (this) {
            if (bucketReady) {
                return;
            }
            try {
                s3.headBucket(b -> b.bucket(bucket));
            } catch (NoSuchBucketException e) {
                create();
            } catch (S3Exception e) {
                if (e.statusCode() != 404) {
                    throw e;
                }
                create();
            }
            bucketReady = true;
        }
    }
}
