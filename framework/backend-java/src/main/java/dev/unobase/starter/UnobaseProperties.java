package dev.unobase.starter;

import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

import dev.unobase.starter.web.CorsFilter;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Unobase settings, under the {@code unobase.*} prefix.
 */
@ConfigurationProperties("unobase")
public class UnobaseProperties {


    /** The deployments, matching the {@code db/seeds/<environment>} folders. */
    public static final List<String> ENVIRONMENTS = List.of("local", "staging", "production");

    /**
     * {@code UB_DEV_MODE}: true for local development (the Nx serve targets): functions re-checked after migrations,
     * error details, API documentation. False (default) everywhere else, including Docker images in the local
     * environment (docs/configuration.md#dev-mode-and-environment).
     */
    private boolean devMode;

    /** {@code UB_ENV}: which deployment (local, staging or production); selects {@code db/seeds/<environment>}. */
    private String environment = "local";

    /** An http(s) URL without a trailing slash, query or fragment, as in UB_APP_URL. Like the Node backend. */
    private static final Pattern APP_URL = Pattern.compile("^https?://[^\\s/?#]+(/[^\\s?#]*[^\\s?#/])?$");

    /**
     * {@code UB_APP_URL}: the frontend's URL, e.g. {@code https://app.example.com}, for the links in emails
     * ({@code /verify-email}, {@code /reset-password}, docs/authentication.md). Required: checked by {@link #checkAppUrl()}.
     */
    private String appUrl = "";

    public String getAppUrl() {
        return appUrl;
    }

    public void setAppUrl(String appUrl) {
        String value = appUrl == null ? "" : appUrl.trim();
        if (!value.isEmpty() && !APP_URL.matcher(value).matches()) {
            throw new IllegalArgumentException(
                    "UB_APP_URL must be an http(s) URL without a trailing slash, e.g. https://app.example.com, got: "
                            + value);
        }
        this.appUrl = value;
    }

    /** UB_APP_URL is required: the links in the verification and password reset emails point to the frontend. */
    public String checkAppUrl() {
        if (appUrl.isEmpty()) {
            throw new IllegalStateException("UB_APP_URL is required (the frontend's URL, for the links in emails)");
        }
        return appUrl;
    }

    public boolean isDevMode() {
        return devMode;
    }

    public void setDevMode(boolean devMode) {
        this.devMode = devMode;
    }

    /** The session cookie is HTTPS-only: {@code UB_AUTH_COOKIE_SECURE} if set, otherwise true outside dev mode. */
    public boolean isCookieSecure() {
        return auth.getCookieSecure() != null ? auth.getCookieSecure() : !devMode;
    }

    private final Db db = new Db();
    private final Api api = new Api();
    private final Auth auth = new Auth();
    private final Cors cors = new Cors();
    private final Storage storage = new Storage();
    private final Realtime realtime = new Realtime();
    private final Jobs jobs = new Jobs();
    private final Email email = new Email();

    public String getEnvironment() {
        return environment;
    }

    public void setEnvironment(String environment) {
        if (!ENVIRONMENTS.contains(environment)) {
            throw new IllegalArgumentException(
                    "UB_ENV must be one of " + String.join(", ", ENVIRONMENTS) + ", got: " + environment);
        }
        this.environment = environment;
    }

    public Db getDb() {
        return db;
    }

    public Api getApi() {
        return api;
    }

    public Cors getCors() {
        return cors;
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

    public Jobs getJobs() {
        return jobs;
    }

    public Email getEmail() {
        return email;
    }

    /** Email (docs/email.md): {@code UB_EMAIL_FROM} and {@code UB_SMTP_*}. No SMTP host: emails go to the log. */
    public static class Email {
        /** {@code UB_EMAIL_FROM}: the sender, e.g. {@code My App <no-reply@example.com>}. Required with an SMTP host. */
        private String from = "";
        private final Smtp smtp = new Smtp();

        public String getFrom() {
            return from;
        }

        public void setFrom(String from) {
            this.from = from == null ? "" : from.trim();
        }

        public Smtp getSmtp() {
            return smtp;
        }

        /** Checked once every value is bound: the sender is required with an SMTP host. Like the Node backend. */
        public void check() {
            if (!smtp.getHost().isEmpty() && from.isEmpty()) {
                throw new IllegalArgumentException("UB_EMAIL_FROM is required with UB_SMTP_HOST");
            }
            if (from.isEmpty()) {
                from = "Unobase <no-reply@localhost>";
            }
        }

        public static class Smtp {
            private static final List<String> SECURITY = List.of("starttls", "tls", "none");

            /** {@code UB_SMTP_HOST}. Empty: no server, emails are written to the log. */
            private String host = "";
            /** {@code UB_SMTP_PORT}. */
            private int port = 587;
            private String username = "";
            private String password = "";
            /** {@code UB_SMTP_SECURITY}: starttls (port 587), tls (port 465) or none (e.g. Mailpit). */
            private String security = "starttls";

            public String getHost() {
                return host;
            }

            public void setHost(String host) {
                this.host = host == null ? "" : host.trim();
            }

            public int getPort() {
                return port;
            }

            public void setPort(int port) {
                if (port < 1 || port > 65535) {
                    throw new IllegalArgumentException("UB_SMTP_PORT must be a port number, got: " + port);
                }
                this.port = port;
            }

            public String getUsername() {
                return username;
            }

            public void setUsername(String username) {
                this.username = username == null ? "" : username;
            }

            public String getPassword() {
                return password;
            }

            public void setPassword(String password) {
                this.password = password == null ? "" : password;
            }

            public String getSecurity() {
                return security;
            }

            public void setSecurity(String security) {
                if (!SECURITY.contains(security)) {
                    throw new IllegalArgumentException(
                            "UB_SMTP_SECURITY must be one of " + String.join(", ", SECURITY) + ", got: " + security);
                }
                this.security = security;
            }
        }
    }

    /** Background jobs (docs/jobs.md). */
    public static class Jobs {
        /** {@code UB_JOBS_CONCURRENCY}: jobs this instance runs at the same time; 0: none, and no schedules. */
        private int concurrency = 2;
        /** {@code UB_JOBS_RETENTION_DAYS}: done and failed jobs are deleted after this many days. */
        private int retentionDays = 7;

        public int getConcurrency() {
            return concurrency;
        }

        public void setConcurrency(int concurrency) {
            if (concurrency < 0 || concurrency > 100) {
                throw new IllegalArgumentException(
                        "UB_JOBS_CONCURRENCY must be a number of jobs (0 to 100), got: " + concurrency);
            }
            this.concurrency = concurrency;
        }

        public int getRetentionDays() {
            return retentionDays;
        }

        public void setRetentionDays(int retentionDays) {
            if (retentionDays < 1 || retentionDays > 3650) {
                throw new IllegalArgumentException(
                        "UB_JOBS_RETENTION_DAYS must be a number of days (1 to 3650), got: " + retentionDays);
            }
            this.retentionDays = retentionDays;
        }
    }

    /** Realtime events (docs/realtime.md). */
    public static class Realtime {
        /** {@code UB_REALTIME_RETENTION_HOURS}: how long events are kept for clients to resume. */
        private int retentionHours = 24;

        public int getRetentionHours() {
            return retentionHours;
        }

        public void setRetentionHours(int retentionHours) {
            if (retentionHours < 1 || retentionHours > 24 * 365) {
                throw new IllegalArgumentException(
                        "UB_REALTIME_RETENTION_HOURS must be a number of hours (1 or more), got: " + retentionHours);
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

    public static class Cors {
        /**
         * {@code UB_CORS_ORIGINS}: frontends on another origin allowed to call the API with the session cookie,
         * comma-separated (docs/deployment.md). Default: none, the frontend is on the same origin.
         */
        private List<String> origins = List.of();

        public List<String> getOrigins() {
            return origins;
        }

        /** Each one {@code scheme://host[:port]}; anything else stops the app at startup. */
        public void setOrigins(List<String> origins) {
            List<String> cleaned = origins.stream().map(String::trim).filter(o -> !o.isEmpty()).toList();
            List<String> invalid = cleaned.stream().filter(o -> !CorsFilter.isOrigin(o)).toList();
            if (!invalid.isEmpty()) {
                throw new IllegalArgumentException("UB_CORS_ORIGINS: " + String.join(", ", invalid.stream()
                        .map(o -> "\"" + o + "\"").toList())
                        + " not an origin (scheme://host[:port], no path or trailing slash)");
            }
            this.origins = cleaned;
        }
    }

    public static class Auth {
        /** Name of the HttpOnly session cookie. */
        private String cookieName = "unobase_session";
        /** Session lifetime in days. */
        private int sessionDays = 30;
        /** Send the session cookie only over HTTPS. Unset (null): false in dev mode, true otherwise. */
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

        /**
         * {@code UB_AUTH_REQUIRE_VERIFIED_EMAIL}: no session before the email address is confirmed (signup gives none,
         * login answers 403 {@code email_not_verified}). Default false.
         */
        private boolean requireVerifiedEmail;

        public boolean isRequireVerifiedEmail() {
            return requireVerifiedEmail;
        }

        public void setRequireVerifiedEmail(boolean requireVerifiedEmail) {
            this.requireVerifiedEmail = requireVerifiedEmail;
        }
    }

    public static class Storage {
        private static final Pattern MEDIA_RANGE =
                Pattern.compile("[a-z0-9][a-z0-9!#$&^_.+-]*/(\\*|[a-z0-9][a-z0-9!#$&^_.+-]*)");

        /** {@code local} (default) or {@code s3}. */
        private String type = "local";
        /** {@code UB_STORAGE_MAX_FILE_SIZE_MB}: the largest file accepted, from 1 to 1024 MB (docs/storage.md). */
        private int maxFileSizeMb = 10;
        /**
         * {@code UB_STORAGE_ALLOWED_TYPES}: the content types accepted, {@code type/subtype} or {@code type/*}
         * (e.g. {@code image/*,application/pdf}). Empty: any.
         */
        private List<String> allowedTypes = List.of();
        private final Local local = new Local();
        private final S3 s3 = new S3();

        public String getType() {
            return type;
        }

        public void setType(String type) {
            this.type = type;
        }

        public int getMaxFileSizeMb() {
            return maxFileSizeMb;
        }

        public void setMaxFileSizeMb(int maxFileSizeMb) {
            if (maxFileSizeMb < 1 || maxFileSizeMb > 1024) {
                throw new IllegalArgumentException(
                        "UB_STORAGE_MAX_FILE_SIZE_MB must be a number of MB (1 to 1024), got: " + maxFileSizeMb);
            }
            this.maxFileSizeMb = maxFileSizeMb;
        }

        public List<String> getAllowedTypes() {
            return allowedTypes;
        }

        public void setAllowedTypes(List<String> allowedTypes) {
            List<String> types = allowedTypes.stream().map(type -> type.trim().toLowerCase(Locale.ROOT))
                    .filter(type -> !type.isEmpty()).toList();
            for (String type : types) {
                if (!MEDIA_RANGE.matcher(type).matches()) {
                    throw new IllegalArgumentException("UB_STORAGE_ALLOWED_TYPES: \"" + type
                            + "\" is not a content type (type/subtype or type/*)");
                }
            }
            this.allowedTypes = types;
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
            /**
             * {@code UB_S3_PUBLIC_BUCKET}: public files, read by browsers straight from the storage
             * (docs/storage.md). Empty: {@code <bucket>-public}.
             */
            private String publicBucket;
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

            /** {@code UB_S3_PUBLIC_BUCKET}, or {@code <bucket>-public}. */
            public String getPublicBucket() {
                if (publicBucket != null && !publicBucket.isBlank()) {
                    return publicBucket;
                }
                return bucket == null || bucket.isBlank() ? null : bucket + "-public";
            }

            public void setPublicBucket(String publicBucket) {
                this.publicBucket = publicBucket;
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
