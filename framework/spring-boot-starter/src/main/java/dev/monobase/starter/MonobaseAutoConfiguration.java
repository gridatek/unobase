package dev.monobase.starter;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.stream.Stream;

import dev.monobase.starter.auth.AuthController;
import dev.monobase.starter.auth.AuthService;
import dev.monobase.starter.auth.SessionAuthenticationFilter;
import dev.monobase.starter.db.DatabaseBootstrapCallback;
import dev.monobase.starter.db.MonobaseDb;
import dev.monobase.starter.rpc.FunctionRegistry;
import dev.monobase.starter.rpc.RpcController;
import dev.monobase.starter.storage.FileStore;
import dev.monobase.starter.storage.LocalFileStore;
import dev.monobase.starter.storage.S3FileStore;
import dev.monobase.starter.storage.StorageController;
import dev.monobase.starter.web.ApiExceptionHandler;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.flyway.autoconfigure.FlywayConfigurationCustomizer;
import org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration;
import org.springframework.boot.security.autoconfigure.web.servlet.ServletWebSecurityAutoConfiguration;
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

/**
 * Monobase auto-configuration: Flyway layout and database bootstrap, auto-exposed SQL functions,
 * email + password authentication, private file storage.
 */
@AutoConfiguration(before = {ServletWebSecurityAutoConfiguration.class, UserDetailsServiceAutoConfiguration.class})
@EnableConfigurationProperties(MonobaseProperties.class)
@Import({RpcController.class, AuthController.class, StorageController.class, ApiExceptionHandler.class})
public class MonobaseAutoConfiguration {

    private static final Logger log = LoggerFactory.getLogger(MonobaseAutoConfiguration.class);

    /** Schema for project tables, and Flyway's default schema (unprefixed objects land here, never in public). */
    public static final String PRIVATE_SCHEMA = "private";

    // ---- Database & Flyway -------------------------------------------------------------------

    /**
     * Applies the project's {@code db/} folder layout: versioned migrations first, then repeatable
     * functions, policies, shared seeds and the seeds of the active environment.
     */
    @Bean
    FlywayConfigurationCustomizer monobaseFlywayCustomizer(MonobaseProperties properties) {
        return configuration -> {
            Path db = Path.of(properties.getDb().getLocation()).toAbsolutePath().normalize();
            String[] locations = Stream.of("migrations", "functions", "policies", "seeds/shared",
                            "seeds/" + properties.getEnvironment())
                    .map(folder -> "filesystem:" + db.resolve(folder))
                    .toArray(String[]::new);
            configuration.locations(locations)
                    .defaultSchema(PRIVATE_SCHEMA)
                    .schemas(PRIVATE_SCHEMA)
                    .createSchemas(true);
        };
    }

    @Bean
    DatabaseBootstrapCallback monobaseDatabaseBootstrap(
            @Value("${spring.datasource.username:}") String appUser,
            @Value("${spring.datasource.password:}") String appPassword,
            @Value("${spring.flyway.table:flyway_schema_history}") String historyTable) {
        return new DatabaseBootstrapCallback(appUser, appPassword, PRIVATE_SCHEMA, historyTable);
    }

    @Bean
    @ConditionalOnMissingBean
    MonobaseDb monobaseDb(JdbcClient jdbcClient, TransactionTemplate transactionTemplate) {
        return new MonobaseDb(jdbcClient, transactionTemplate);
    }

    @Bean
    @ConditionalOnMissingBean
    FunctionRegistry monobaseFunctionRegistry(MonobaseDb db) {
        return new FunctionRegistry(db);
    }

    // ---- Authentication ----------------------------------------------------------------------

    @Bean
    @ConditionalOnMissingBean
    PasswordEncoder monobasePasswordEncoder() {
        return PasswordEncoderFactories.createDelegatingPasswordEncoder();
    }

    @Bean
    @ConditionalOnMissingBean
    AuthService monobaseAuthService(MonobaseDb db, PasswordEncoder passwordEncoder, MonobaseProperties properties) {
        return new AuthService(db, passwordEncoder, properties);
    }

    /** Monobase authenticates with session tokens only; this also disables Boot's generated default user. */
    @Bean
    @ConditionalOnMissingBean
    AuthenticationManager monobaseAuthenticationManager() {
        return authentication -> {
            throw new ProviderNotFoundException("Monobase authenticates requests with session tokens");
        };
    }

    /**
     * Default security rules (replace by declaring your own {@link SecurityFilterChain}):
     * signup/login/logout, {@code /rpc/**} (anon or authenticated, decided by PostgreSQL) and health are open;
     * everything else, including custom endpoints, requires a logged-in user.
     *
     * <p>CSRF tokens are not used: the session cookie is {@code SameSite=Strict}.
     */
    @Bean
    @ConditionalOnMissingBean(SecurityFilterChain.class)
    SecurityFilterChain monobaseSecurityFilterChain(HttpSecurity http, AuthService authService,
                                                    MonobaseProperties properties) throws Exception {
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
                        .requestMatchers("/auth/signup", "/auth/login", "/auth/logout").permitAll()
                        .requestMatchers("/rpc/**").permitAll()
                        .requestMatchers("/actuator/health", "/actuator/health/**").permitAll()
                        .requestMatchers("/error").permitAll()
                        .anyRequest().authenticated())
                .addFilterBefore(new SessionAuthenticationFilter(authService, properties.getAuth().getCookieName()),
                        UsernamePasswordAuthenticationFilter.class);
        return http.build();
    }

    // ---- Storage -----------------------------------------------------------------------------

    @Bean
    @ConditionalOnMissingBean
    FileStore monobaseFileStore(MonobaseProperties properties) {
        MonobaseProperties.Storage storage = properties.getStorage();
        return switch (storage.getType()) {
            case "local" -> {
                Path path = Path.of(storage.getLocal().getPath()).toAbsolutePath().normalize();
                log.info("Monobase: storage = local disk ({})", path);
                yield new LocalFileStore(path);
            }
            case "s3" -> {
                MonobaseProperties.Storage.S3 s3 = storage.getS3();
                log.info("Monobase: storage = s3 (bucket '{}' at {})", s3.getBucket(),
                        s3.getEndpoint() == null || s3.getEndpoint().isBlank() ? "AWS" : s3.getEndpoint());
                yield new S3FileStore(s3);
            }
            default -> throw new IllegalStateException(
                    "monobase.storage.type must be 'local' or 's3', got: " + storage.getType());
        };
    }
}
