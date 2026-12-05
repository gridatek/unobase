package dev.unobase.starter;

import java.util.List;
import java.util.Map;

import org.springframework.boot.EnvironmentPostProcessor;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.context.config.ConfigDataEnvironmentPostProcessor;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.OriginTrackedMapPropertySource;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertySource;

/**
 * The environment and dev mode, set only by {@code UB_ENV} and {@code UB_DEV_MODE} (the Nx targets, the Docker images,
 * the servers), never by a config file: a {@code dev-mode: true} in {@code application.yml} would ship dev mode to
 * production. They also become Spring profiles (docs/configuration.md#spring-profiles-java-backend). Profiles set with
 * {@code SPRING_PROFILES_ACTIVE} are kept.
 */
public final class UnobaseProfiles {

    /** The profile active in dev mode, for {@code @Profile("devMode")} beans. Not an environment: no config file. */
    public static final String DEV_MODE = "devMode";

    /** The property source holding the two values, above the config files. */
    static final String SOURCE = "unobase-environment-and-dev-mode";

    private static final String ENVIRONMENT = "unobase.environment";
    private static final String DEV_MODE_PROPERTY = "unobase.dev-mode";

    private UnobaseProfiles() {}

    /**
     * Before the config files are read: takes {@code UB_ENV} and {@code UB_DEV_MODE} (environment variables, system
     * properties, the command line; also as {@code unobase.environment} and {@code unobase.dev-mode}, e.g. in tests),
     * puts them above the config files, and activates the environment's profile ({@code local}, {@code staging} or
     * {@code production}), so that {@code application-<env>.yml} is loaded. An unknown environment adds no profile:
     * {@link UnobaseProperties} stops the app.
     */
    public static class Environment implements EnvironmentPostProcessor, Ordered {

        @Override
        public int getOrder() {
            return ConfigDataEnvironmentPostProcessor.ORDER - 1;
        }

        @Override
        public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
            String name = read(environment, "UB_ENV", ENVIRONMENT, "local");
            String devMode = read(environment, "UB_DEV_MODE", DEV_MODE_PROPERTY, "false");
            environment.getPropertySources().addFirst(
                    new MapPropertySource(SOURCE, Map.of(ENVIRONMENT, name, DEV_MODE_PROPERTY, devMode)));
            if (UnobaseProperties.ENVIRONMENTS.contains(name)) {
                environment.addActiveProfile(name);
            }
        }

        private static String read(ConfigurableEnvironment environment, String variable, String property,
                String fallback) {
            return environment.getProperty(variable, environment.getProperty(property, fallback)).trim();
        }
    }

    /**
     * After the config files are read: refuses a config file that sets the environment or dev mode, then activates
     * {@code devMode} when dev mode is on. It loads no {@code application-devMode.yml}: there is no dev environment,
     * by design. A value that isn't a boolean stops the app.
     */
    public static class DevMode implements EnvironmentPostProcessor, Ordered {

        @Override
        public int getOrder() {
            return ConfigDataEnvironmentPostProcessor.ORDER + 1;
        }

        @Override
        public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
            for (PropertySource<?> source : environment.getPropertySources()) {
                if (source instanceof OriginTrackedMapPropertySource && source.getName().startsWith("Config resource")) {
                    for (String property : List.of(ENVIRONMENT, DEV_MODE_PROPERTY)) {
                        if (source.containsProperty(property)) {
                            throw new IllegalStateException("Unobase: " + property + " is set in a config file ("
                                    + source.getName() + "). Set UB_ENV and UB_DEV_MODE as environment variables "
                                    + "instead (docs/configuration.md#dev-mode-and-environment).");
                        }
                    }
                }
            }
            if (Binder.get(environment).bind(DEV_MODE_PROPERTY, Boolean.class).orElse(false)) {
                environment.addActiveProfile(DEV_MODE);
            }
        }
    }
}
