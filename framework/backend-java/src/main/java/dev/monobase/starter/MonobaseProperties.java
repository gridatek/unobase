package dev.monobase.starter;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Monobase settings, under the {@code monobase.*} prefix.
 */
@ConfigurationProperties("monobase")
public class MonobaseProperties {

    /** Active environment; selects the {@code db/seeds/<environment>} folder. */
    private String environment = "local";

    private final Db db = new Db();
    private final Auth auth = new Auth();
    private final Storage storage = new Storage();

    public String getEnvironment() {
        return environment;
    }

    public void setEnvironment(String environment) {
        this.environment = environment;
    }

    public Db getDb() {
        return db;
    }

    public Auth getAuth() {
        return auth;
    }

    public Storage getStorage() {
        return storage;
    }

    public static class Db {
        /** Path to the project's {@code db/} folder (migrations, functions, policies, seeds). */
        private String location = "db";

        public String getLocation() {
            return location;
        }

        public void setLocation(String location) {
            this.location = location;
        }
    }

    public static class Auth {
        /** Name of the HttpOnly session cookie. */
        private String cookieName = "monobase_session";
        /** Session lifetime in days. */
        private int sessionDays = 30;
        /** Send the session cookie only over HTTPS. Enable in production. */
        private boolean cookieSecure = false;

        public String getCookieName() {
            return cookieName;
        }

        public void setCookieName(String cookieName) {
            this.cookieName = cookieName;
        }

        public int getSessionDays() {
            return sessionDays;
        }

        public void setSessionDays(int sessionDays) {
            this.sessionDays = sessionDays;
        }

        public boolean isCookieSecure() {
            return cookieSecure;
        }

        public void setCookieSecure(boolean cookieSecure) {
            this.cookieSecure = cookieSecure;
        }
    }

    public static class Storage {
        /** {@code local} (default) or {@code s3}. */
        private String type = "local";
        private final Local local = new Local();
        private final S3 s3 = new S3();

        public String getType() {
            return type;
        }

        public void setType(String type) {
            this.type = type;
        }

        public Local getLocal() {
            return local;
        }

        public S3 getS3() {
            return s3;
        }

        public static class Local {
            /** Folder where files are stored. */
            private String path = "data/storage";

            public String getPath() {
                return path;
            }

            public void setPath(String path) {
                this.path = path;
            }
        }

        public static class S3 {
            /** Endpoint of the S3-compatible service (e.g. Cloudflare R2, RustFS). Empty = AWS S3. */
            private String endpoint;
            private String region = "auto";
            private String bucket;
            private String accessKey;
            private String secretKey;
            /** Use path-style URLs (needed by most self-hosted S3 servers, e.g. RustFS). */
            private boolean pathStyle = true;
            /** Create the bucket on first use if it does not exist (development and CI). */
            private boolean createBucket = false;

            public boolean isCreateBucket() {
                return createBucket;
            }

            public void setCreateBucket(boolean createBucket) {
                this.createBucket = createBucket;
            }

            public String getEndpoint() {
                return endpoint;
            }

            public void setEndpoint(String endpoint) {
                this.endpoint = endpoint;
            }

            public String getRegion() {
                return region;
            }

            public void setRegion(String region) {
                this.region = region;
            }

            public String getBucket() {
                return bucket;
            }

            public void setBucket(String bucket) {
                this.bucket = bucket;
            }

            public String getAccessKey() {
                return accessKey;
            }

            public void setAccessKey(String accessKey) {
                this.accessKey = accessKey;
            }

            public String getSecretKey() {
                return secretKey;
            }

            public void setSecretKey(String secretKey) {
                this.secretKey = secretKey;
            }

            public boolean isPathStyle() {
                return pathStyle;
            }

            public void setPathStyle(boolean pathStyle) {
                this.pathStyle = pathStyle;
            }
        }
    }
}
