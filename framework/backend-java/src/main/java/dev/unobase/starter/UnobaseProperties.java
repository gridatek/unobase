package dev.unobase.starter;

import java.util.List;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Unobase settings, under the {@code unobase.*} prefix.
 */
@ConfigurationProperties("unobase")
public class UnobaseProperties {

    /** How the code runs (docs/configuration.md#mode-and-environment). */
    public enum Mode {
        /** Local development (the Nx serve targets): functions re-checked after migrations, error details. */
        DEV,
        /** Everything else, including Docker images in the local environment: the safe default. */
        PROD
    }

    /** The deployments, matching the {@code db/seeds/<environment>} folders. */
    public static final List<String> ENVIRONMENTS = List.of("local", "staging", "production");

    /** {@code UNOBASE_MODE}: dev or prod. Default prod. */
    private Mode mode = Mode.PROD;

    /** {@code UNOBASE_ENV}: which deployment (local, staging or production); selects {@code db/seeds/<environment>}. */
    private String environment = "local";

    public Mode getMode() {
        return mode;
    }

    /** Bound from {@code dev} or {@code prod} (any case); any other value stops the app at startup. */
    public void setMode(Mode mode) {
        this.mode = mode;
    }

    public boolean isDev() {
        return mode == Mode.DEV;
    }

    /** The session cookie is HTTPS-only: {@code AUTH_COOKIE_SECURE} if set, otherwise true in prod mode. */
    public boolean isCookieSecure() {
        return auth.getCookieSecure() != null ? auth.getCookieSecure() : mode == Mode.PROD;
    }

    private final Db db = new Db();
    private final Api api = new Api();
    private final Auth auth = new Auth();
    private final Storage storage = new Storage();
    private final Realtime realtime = new Realtime();

    public String getEnvironment() {
        return environment;
    }

    public void setEnvironment(String environment) {
        if (!ENVIRONMENTS.contains(environment)) {
            throw new IllegalArgumentException(
                    "UNOBASE_ENV must be one of " + String.join(", ", ENVIRONMENTS) + ", got: " + environment);
        }
        this.environment = environment;
    }

    public Db getDb() {
        return db;
    }

    public Api getApi() {
        return api;
    }

    public Auth getAuth() {
        return auth;
    }

    public Storage getStorage() {
        return storage;
    }

    public Realtime getRealtime() {
        return realtime;
    }

    /** Realtime events (docs/realtime.md). */
    public static class Realtime {
        /** {@code REALTIME_RETENTION_HOURS}: how long events are kept for clients to resume. */
        private int retentionHours = 24;

        public int getRetentionHours() {
            return retentionHours;
        }

        public void setRetentionHours(int retentionHours) {
            if (retentionHours < 1 || retentionHours > 24 * 365) {
                throw new IllegalArgumentException(
                        "REALTIME_RETENTION_HOURS must be a number of hours (1 or more), got: " + retentionHours);
            }
            this.retentionHours = retentionHours;
        }
    }

    /** The project's own OpenAPI file for its custom endpoints (docs/openapi.md). */
    public static class Api {
        /** Path to the project's {@code api/} folder, with {@code openapi.yaml}. Optional: it may not exist. */
        private String location = "api";

        public String getLocation() {
            return location;
        }

        public void setLocation(String location) {
            this.location = location;
        }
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
        private String cookieName = "unobase_session";
        /** Session lifetime in days. */
        private int sessionDays = 30;
        /** Send the session cookie only over HTTPS. Unset (null): true in prod mode, false in dev mode. */
        private Boolean cookieSecure;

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

        /** As configured, or null; use {@link UnobaseProperties#isCookieSecure()} for the value in effect. */
        public Boolean getCookieSecure() {
            return cookieSecure;
        }

        public void setCookieSecure(Boolean cookieSecure) {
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
