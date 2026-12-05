package dev.unobase.starter;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import javax.sql.DataSource;

import jakarta.servlet.DispatcherType;
import jakarta.servlet.MultipartConfigElement;

import dev.unobase.starter.auth.AuthController;
import dev.unobase.starter.auth.AuthService;
import dev.unobase.starter.auth.SessionAuthenticationFilter;
import dev.unobase.starter.db.MigrationCheck;
import dev.unobase.starter.db.UnobaseDb;
import dev.unobase.starter.email.EmailMessage;
import dev.unobase.starter.email.LogMailer;
import dev.unobase.starter.email.Mailer;
import dev.unobase.starter.email.SmtpMailer;
import dev.unobase.starter.jobs.JobHandler;
import dev.unobase.starter.jobs.JobWorker;
import dev.unobase.starter.openapi.OpenApiController;
import dev.unobase.starter.openapi.ProjectSpec;
import dev.unobase.starter.realtime.RealtimeController;
import dev.unobase.starter.realtime.LiveHub;
import dev.unobase.starter.realtime.RealtimeHub;
import dev.unobase.starter.rpc.FunctionRegistry;
import dev.unobase.starter.rpc.RpcController;
import dev.unobase.starter.storage.FileStore;
import dev.unobase.starter.storage.LocalFileStore;
import dev.unobase.starter.storage.PublicFileStore;
import dev.unobase.starter.storage.S3FileStore;
import dev.unobase.starter.storage.StorageController;
import dev.unobase.starter.web.ApiExceptionHandler;
import dev.unobase.starter.web.CorsFilter;
import dev.unobase.starter.web.ProjectApiExceptionHandler;
import dev.unobase.starter.web.RequestErrorHandler;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.boot.security.autoconfigure.web.servlet.SecurityFilterProperties;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration;
import org.springframework.boot.security.autoconfigure.web.servlet.ServletWebSecurityAutoConfiguration;
import org.springframework.boot.servlet.autoconfigure.MultipartAutoConfiguration;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.ProviderNotFoundException;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.server.standard.ServletServerContainerFactoryBean;

/**
 * Unobase auto-configuration: database startup check, auto-exposed SQL functions,
 * email + password authentication, private file storage, realtime events.
 */
@AutoConfiguration(before = {ServletWebSecurityAutoConfiguration.class, UserDetailsServiceAutoConfiguration.class,
        MultipartAutoConfiguration.class})
@EnableConfigurationProperties(UnobaseProperties.class)
@EnableWebSocket
@Import({RpcController.class, AuthController.class, StorageController.class, ApiExceptionHandler.class,
        RequestErrorHandler.class, ProjectApiExceptionHandler.class, OpenApiController.class, RealtimeController.class})
public class UnobaseAutoConfiguration {

    private static final Logger log = LoggerFactory.getLogger(UnobaseAutoConfiguration.class);

    // ---- Database ----------------------------------------------------------------------------

    /**
     * The app never migrates: Flyway runs before it starts (docs/migrations.md). At startup it only checks,
     * read-only, that the database matches the project's {@code db/} folder, and refuses to start otherwise.
     */
    @Bean
    SmartInitializingSingleton unobaseMigrationCheck(DataSource dataSource, UnobaseProperties properties) {
        return () -> {
            log.info("Unobase: dev mode = {}, environment = {}", properties.isDevMode() ? "on" : "off",
                    properties.getEnvironment());
            int applied = MigrationCheck.verify(dataSource, Path.of(properties.getDb().getLocation()),
                    properties.getEnvironment());
            log.info("Unobase: database is up to date ({} migrations applied)", applied);
        };
    }

    /** The project's own spec (docs/openapi.md): refuse to start when it breaks a rule, in both modes. */
    @Bean
    SmartInitializingSingleton unobaseProjectSpecCheck(UnobaseProperties properties) {
        return () -> ProjectSpec.load(Path.of(properties.getApi().getLocation()), OpenApiController.fixedSpec());
    }

    /**
     * Dev mode: the project's routes and its spec in step (docs/openapi.md). Only warnings. The framework's own
     * controllers, and routes without an HTTP method, are left out.
     */
    @Bean
    ApplicationListener<ApplicationReadyEvent> unobaseProjectRoutesCheck(UnobaseProperties properties) {
        return event -> {
            if (!properties.isDevMode()) {
                return;
            }
            RequestMappingHandlerMapping mapping = event.getApplicationContext()
                    .getBean("requestMappingHandlerMapping", RequestMappingHandlerMapping.class);
            List<ProjectSpec.Route> routes = new ArrayList<>();
            mapping.getHandlerMethods().forEach((info, handler) -> {
                String type = handler.getBeanType().getName();
                if (type.startsWith("dev.unobase.starter.") || type.startsWith("org.springframework.")) {
                    return;
                }
                for (String path : info.getPatternValues()) {
                    for (var method : info.getMethodsCondition().getMethods()) {
                        routes.add(new ProjectSpec.Route(method.name(), path));
                    }
                }
            });
            Map<String, Object> project = ProjectSpec.load(Path.of(properties.getApi().getLocation()),
                    OpenApiController.fixedSpec());
            for (String warning : ProjectSpec.compareRoutes(project, routes)) {
                log.warn("Unobase: {}", warning);
            }
        };
    }

    @Bean
    @ConditionalOnMissingBean
    UnobaseDb unobaseDb(JdbcClient jdbcClient, TransactionTemplate transactionTemplate) {
        return new UnobaseDb(jdbcClient, transactionTemplate);
    }

    @Bean
    @ConditionalOnMissingBean
    FunctionRegistry unobaseFunctionRegistry(UnobaseDb db, UnobaseProperties properties) {
        // Dev: pick up new and changed functions after a migrate. Prod: read once, a deploy restarts the backend.
        return new FunctionRegistry(db, properties.isDevMode() ? FunctionRegistry.DEFAULT_CHECK_INTERVAL : null);
    }

    // ---- Authentication ----------------------------------------------------------------------

    @Bean
    @ConditionalOnMissingBean
    PasswordEncoder unobasePasswordEncoder() {
        return PasswordEncoderFactories.createDelegatingPasswordEncoder();
    }

    @Bean
    @ConditionalOnMissingBean
    AuthService unobaseAuthService(UnobaseDb db, PasswordEncoder passwordEncoder, UnobaseProperties properties) {
        return new AuthService(db, passwordEncoder, properties);
    }

    /** Unobase authenticates with session tokens only; this also disables Boot's generated default user. */
    @Bean
    @ConditionalOnMissingBean
    AuthenticationManager unobaseAuthenticationManager() {
        return authentication -> {
            throw new ProviderNotFoundException("Unobase authenticates requests with session tokens");
        };
    }

    /**
     * Default security rules (replace by declaring your own {@link SecurityFilterChain}):
     * signup/login/logout, {@code /rpc/**} (anon or authenticated, decided by PostgreSQL) and health are open;
     * everything else, including custom endpoints, requires a logged-in user.
     *
     * <p>CSRF tokens are not used: the session cookie is {@code SameSite=Strict}.
     */
    /**
     * Uploads: at most {@code UB_STORAGE_MAX_FILE_SIZE_MB} per file (docs/storage.md), and 1 MB more for the whole
     * request (the multipart framing and the other fields).
     */
    @Bean
    @ConditionalOnMissingBean(MultipartConfigElement.class)
    MultipartConfigElement unobaseMultipartConfig(UnobaseProperties properties) {
        long max = properties.getStorage().getMaxFileSizeMb() * 1024L * 1024L;
        return new MultipartConfigElement("", max, max + 1024L * 1024L, 0);
    }

    @Bean
    @ConditionalOnMissingBean(SecurityFilterChain.class)
    SecurityFilterChain unobaseSecurityFilterChain(HttpSecurity http, AuthService authService,
                                                    UnobaseProperties properties) throws Exception {
        http.csrf(csrf -> csrf.disable())
                .httpBasic(basic -> basic.disable())
                .formLogin(form -> form.disable())
                .logout(logout -> logout.disable())
                .requestCache(cache -> cache.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .exceptionHandling(errors -> errors.authenticationEntryPoint((request, response, e) -> {
                    response.setStatus(HttpStatus.UNAUTHORIZED.value());
                    response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                    response.getOutputStream().write(
                            "{\"error\":\"unauthorized\",\"message\":\"Not logged in\"}".getBytes(StandardCharsets.UTF_8));
                }))
                .authorizeHttpRequests(auth -> auth
                        // The end of an SSE stream (async dispatch): the request was authorized when it started.
                        .dispatcherTypeMatchers(DispatcherType.ASYNC).permitAll()
                        .requestMatchers("/auth/signup", "/auth/login", "/auth/logout").permitAll()
                        // Opened from the links in emails, maybe on another device (docs/authentication.md).
                        .requestMatchers("/auth/verify-email", "/auth/forgot-password", "/auth/reset-password")
                        .permitAll()
                        .requestMatchers("/rpc/**").permitAll()
                        // Public files (docs/storage.md), when local storage has no web address of its own.
                        .requestMatchers("/storage/public/**").permitAll()
                        // Live channels: the socket logs in itself (cookie or auth message), docs/realtime.md
                        .requestMatchers("/realtime/socket").permitAll()
                        .requestMatchers("/actuator/health", "/actuator/health/**").permitAll()
                        // Dev mode only; 404 otherwise, for everyone (docs/openapi.md)
                        .requestMatchers("/openapi.json", "/docs").permitAll()
                        .requestMatchers("/error").permitAll()
                        .anyRequest().authenticated())
                .addFilterBefore(new SessionAuthenticationFilter(authService, properties.getAuth().getCookieName()),
                        UsernamePasswordAuthenticationFilter.class);
        return http.build();
    }

    /**
     * Frontends on another origin ({@code UB_CORS_ORIGINS}, docs/deployment.md): before the security filters, which
     * preflight requests can't pass. Not registered without origins.
     */
    @Bean
    @ConditionalOnMissingBean(name = "unobaseCorsFilter")
    FilterRegistrationBean<CorsFilter> unobaseCorsFilter(UnobaseProperties properties) {
        FilterRegistrationBean<CorsFilter> registration =
                new FilterRegistrationBean<>(new CorsFilter(properties.getCors().getOrigins()));
        registration.setOrder(SecurityFilterProperties.DEFAULT_FILTER_ORDER - 1);
        registration.setEnabled(!properties.getCors().getOrigins().isEmpty());
        return registration;
    }

    // ---- Realtime ----------------------------------------------------------------------------

    /** Realtime events over SSE (docs/realtime.md): started and stopped with the application. */
    @Bean
    @ConditionalOnMissingBean
    RealtimeHub unobaseRealtimeHub(UnobaseDb db, DataSource dataSource, AuthService authService,
                                   UnobaseProperties properties) {
        RealtimeHub hub = new RealtimeHub(db, dataSource, properties.getRealtime().getRetentionHours());
        authService.onLogout(hub::closeSession);
        return hub;
    }

    // ---- Email -------------------------------------------------------------------------------

    /** Sends the send_email jobs (docs/email.md): over SMTP, or to the log without UB_SMTP_HOST. */
    @Bean
    @ConditionalOnMissingBean
    Mailer unobaseMailer(UnobaseProperties properties) {
        UnobaseProperties.Email email = properties.getEmail();
        email.check();
        Mailer mailer = email.getSmtp().getHost().isEmpty() ? new LogMailer() : new SmtpMailer(email);
        log.info("Unobase: email = {}", mailer.description());
        if (email.getSmtp().getHost().isEmpty() && !properties.getEnvironment().equals("local")) {
            log.warn("Unobase: no UB_SMTP_HOST in {}: emails are only written to the log", properties.getEnvironment());
        }
        return mailer;
    }

    /** Emails enqueued by ub_email.send() in SQL (docs/email.md). */
    @Bean
    JobHandler unobaseSendEmail(Mailer mailer) {
        return JobHandler.of(Mailer.SEND_EMAIL, job -> mailer.send(EmailMessage.of(job.payload())));
    }

    // ---- Jobs --------------------------------------------------------------------------------

    /** Background jobs (docs/jobs.md), with the project's {@link JobHandler} beans: started and stopped with the app. */
    @Bean
    @ConditionalOnMissingBean
    JobWorker unobaseJobWorker(UnobaseDb db, DataSource dataSource, ObjectProvider<JobHandler> handlers,
                               UnobaseProperties properties) {
        return new JobWorker(db, dataSource, properties.getJobs().getConcurrency(),
                properties.getJobs().getRetentionDays(), handlers.orderedStream().toList());
    }

    /** Live channels over WebSocket (docs/realtime.md); broadcasts from other instances arrive through the hub. */
    @Bean
    @ConditionalOnMissingBean
    LiveHub unobaseLiveHub(UnobaseDb db, AuthService authService, RealtimeHub hub, UnobaseProperties properties) {
        LiveHub live = new LiveHub(db, authService, properties.getAuth().getCookieName());
        live.allowOrigins(properties.getCors().getOrigins());
        hub.onLive(live::relayed);
        authService.onLogout(live::closeSession);
        return live;
    }

    /**
     * {@code /realtime/socket}. Any origin may connect: a token logs in from anywhere, and the session cookie is only
     * accepted from the backend's own origin (checked by {@link LiveHub}).
     */
    @Bean
    WebSocketConfigurer unobaseLiveSocket(LiveHub live) {
        return registry -> registry.addHandler(live, LiveHub.SOCKET_PATH).addInterceptors(live).setAllowedOrigins("*");
    }

    /** Messages of up to 16 KB, like the Node backend. */
    @Bean
    @ConditionalOnMissingBean
    ServletServerContainerFactoryBean unobaseWebSocketContainer() {
        ServletServerContainerFactoryBean container = new ServletServerContainerFactoryBean();
        container.setMaxTextMessageBufferSize(16 * 1024);
        return container;
    }

    // ---- Storage -----------------------------------------------------------------------------

    @Bean
    @ConditionalOnMissingBean
    FileStore unobaseFileStore(UnobaseProperties properties) {
        UnobaseProperties.Storage storage = properties.getStorage();
        return switch (storage.getType()) {
            case "local" -> {
                Path path = Path.of(storage.getLocal().getPath()).toAbsolutePath().normalize();
                log.info("Unobase: storage = local disk ({})", path);
                yield new LocalFileStore(path);
            }
            case "s3" -> {
                UnobaseProperties.Storage.S3 s3 = storage.getS3();
                log.info("Unobase: storage = s3 (bucket '{}' at {})", s3.getBucket(),
                        s3.getEndpoint() == null || s3.getEndpoint().isBlank() ? "AWS" : s3.getEndpoint());
                yield new S3FileStore(s3);
            }
            default -> throw new IllegalStateException(
                    "unobase.storage.type must be 'local' or 's3', got: " + storage.getType());
        };
    }

    /**
     * Public files (docs/storage.md): a bucket browsers read straight from ({@code UB_S3_PUBLIC_BUCKET}), or the
     * {@code public} folder of local storage, which the backend serves at {@code /storage/public/<id>}.
     */
    @Bean
    @ConditionalOnMissingBean
    PublicFileStore unobasePublicFileStore(UnobaseProperties properties) {
        UnobaseProperties.Storage storage = properties.getStorage();
        if ("s3".equals(storage.getType())) {
            String bucket = storage.getS3().getPublicBucket();
            log.info("Unobase: public files = s3 (bucket '{}')", bucket);
            return new PublicFileStore(new S3FileStore(storage.getS3(), bucket, true));
        }
        Path path = Path.of(storage.getLocal().getPath()).toAbsolutePath().normalize().resolve("public");
        log.info("Unobase: public files = local disk ({})", path);
        return new PublicFileStore(new LocalFileStore(path));
    }
}
