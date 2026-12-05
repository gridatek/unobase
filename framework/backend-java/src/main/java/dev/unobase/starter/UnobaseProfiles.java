package dev.unobase.starter;

import java.util.Locale;
import java.util.Map;
import java.util.Set;

import org.springframework.boot.EnvironmentPostProcessor;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.context.config.ConfigDataEnvironmentPostProcessor;
import org.springframework.boot.env.OriginTrackedMapPropertySource;
import org.springframework.boot.origin.Origin;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertySource;

/**
 * The environment and dev mode come from {@code UB_ENV} and {@code UB_DEV_MODE} (the Nx targets, the Docker images,
 * the servers), and become Spring profiles (docs/configuration.md#spring-profiles-java-backend). A config file may
 * repeat them ({@code dev-mode: ${UB_DEV_MODE:false}}) but not contradict them: a {@code dev-mode: true} committed in
 * {@code application.yml} would otherwise ship dev mode to production. Profiles set with
 * {@code SPRING_PROFILES_ACTIVE} are kept.
 */
public final class UnobaseProfiles {

    /** The profile active in dev mode, for {@code @Profile("devMode")} beans. Not an environment: no config file. */
    public static final String DEV_MODE = "devMode";

    /** The property source holding the two values, above the config files. */
    static final String SOURCE = "unobase-environment-and-dev-mode";

    private static final String ENV_VARIABLE = "UB_ENV";
    private static final String DEV_MODE_VARIABLE = "UB_DEV_MODE";
    private static final String ENV_PROPERTY = "unobase.environment";
    private static final String DEV_MODE_PROPERTY = "unobase.dev-mode";

    /** How Spring reads a boolean property. */
    private static final Set<String> TRUE = Set.of("true", "on", "yes", "1");
    private static final Set<String> FALSE = Set.of("false", "off", "no", "0");

    private UnobaseProfiles() {}

    /**
     * Before the config files are read: takes {@code UB_ENV} (default {@code local}) and {@code UB_DEV_MODE} (default
     * {@code false}) from the environment variables, system properties or the command line, puts them above the config
     * files as {@code unobase.environment} and {@code unobase.dev-mode}, and activates the environment's profile
     * ({@code local}, {@code staging} or {@code production}), so that {@code application-<env>.yml} is loaded. An
     * unknown environment adds no profile: {@link UnobaseProperties} stops the app.
     */
    public static class Environment implements EnvironmentPostProcessor, Ordered {

        @Override
        public int getOrder() {
            return ConfigDataEnvironmentPostProcessor.ORDER - 1;
        }

        @Override
        public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
            String name = environment.getProperty(ENV_VARIABLE, "local").trim();
            String devMode = environment.getProperty(DEV_MODE_VARIABLE, "false").trim();
            environment.getPropertySources().addFirst(
                    new MapPropertySource(SOURCE, Map.of(ENV_PROPERTY, name, DEV_MODE_PROPERTY, devMode)));
            if (UnobaseProperties.ENVIRONMENTS.contains(name)) {
                environment.addActiveProfile(name);
            }
        }
    }

    /**
     * After the config files are read: refuses a config file whose {@code unobase.environment} or
     * {@code unobase.dev-mode} differs from the variable, then activates {@code devMode} when dev mode is on. It loads
     * no {@code application-devMode.yml}: there is no dev environment, by design. A value that isn't a boolean stops
     * the app.
     */
    public static class DevMode implements EnvironmentPostProcessor, Ordered {

        @Override
        public int getOrder() {
            return ConfigDataEnvironmentPostProcessor.ORDER + 1;
        }

        @Override
        public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
            String name = environment.getProperty(ENV_PROPERTY);
            Boolean devMode = bool(environment.getProperty(DEV_MODE_PROPERTY));
            if (devMode == null) {
                throw new IllegalStateException("Unobase: " + DEV_MODE_VARIABLE + " must be true or false, got: "
                        + environment.getProperty(DEV_MODE_PROPERTY));
            }
            for (PropertySource<?> source : environment.getPropertySources()) {
                if (!(source instanceof OriginTrackedMapPropertySource file)) {
                    continue;
                }
                String fileName = file(environment, file, ENV_PROPERTY);
                if (fileName != null && !fileName.equals(name)) {
                    throw mismatch(file, ENV_PROPERTY, fileName, ENV_VARIABLE, name, "${UB_ENV:local}");
                }
                String fileDevMode = file(environment, file, DEV_MODE_PROPERTY);
                if (fileDevMode != null && !devMode.equals(bool(fileDevMode))) {
                    throw mismatch(file, DEV_MODE_PROPERTY, fileDevMode, DEV_MODE_VARIABLE, devMode.toString(),
                            "${UB_DEV_MODE:false}");
                }
            }
            if (devMode) {
                environment.addActiveProfile(DEV_MODE);
            }
        }

        /** The value a config file gives the property, placeholders resolved; null when it doesn't set it. */
        private static String file(ConfigurableEnvironment environment, PropertySource<?> source, String property) {
            Object raw = source.getProperty(property);
            return raw == null ? null : environment.resolvePlaceholders(raw.toString()).trim();
        }

        private static IllegalStateException mismatch(OriginTrackedMapPropertySource source, String property,
                String fileValue, String variable, String value, String placeholder) {
            Origin origin = source.getOrigin(property);
            return new IllegalStateException("Unobase: " + property + " is " + fileValue + " in "
                    + (origin != null ? origin : source.getName()) + ", but " + variable + " is " + value
                    + ". The variable decides: set " + variable + ", or write " + property.substring(8) + ": "
                    + placeholder + " in the file (docs/configuration.md#dev-mode-and-environment).");
        }
    }

    private static Boolean bool(String value) {
        String v = value == null ? "" : value.trim().toLowerCase(Locale.ROOT);
        return TRUE.contains(v) ? Boolean.TRUE : FALSE.contains(v) ? Boolean.FALSE : null;
    }
}
