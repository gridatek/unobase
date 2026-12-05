package dev.unobase.starter;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;

/**
 * The environment and dev mode as Spring profiles (docs/configuration.md#spring-profiles-java-backend). A bare
 * application, without the auto-configuration or a database; its config files are in
 * src/test/resources/unobase-profiles.
 */
class UnobaseProfilesTest {

    @Configuration(proxyBeanMethods = false)
    static class Probe {

        @Bean
        @Profile("production")
        String productionOnly() {
            return "production";
        }

        @Bean
        @Profile("!production")
        String notProduction() {
            return "not production";
        }

        @Bean
        @Profile(UnobaseProfiles.DEV_MODE)
        String devModeOnly() {
            return "dev mode";
        }
    }

    private static ConfigurableApplicationContext run(String... args) {
        return runFrom("unobase-profiles", args);
    }

    private static ConfigurableApplicationContext runFrom(String folder, String... args) {
        return new SpringApplicationBuilder(Probe.class).web(WebApplicationType.NONE)
                .properties("spring.config.location=classpath:/" + folder + "/").run(args);
    }

    @Test
    void localAndNoDevModeByDefault() {
        try (ConfigurableApplicationContext context = run()) {
            assertThat(context.getEnvironment().getActiveProfiles()).containsExactly("local");
            assertThat(context.containsBean("notProduction")).isTrue();
            assertThat(context.containsBean("devModeOnly")).isFalse();
            assertThat(context.getEnvironment().getProperty("probe.file")).isEqualTo("application.yml");
        }
    }

    @Test
    void theEnvironmentLoadsItsConfigFileAndDevModeItsBeans() {
        try (ConfigurableApplicationContext context = run("--UB_ENV=staging", "--UB_DEV_MODE=true")) {
            assertThat(context.getEnvironment().getActiveProfiles()).containsExactlyInAnyOrder("staging", "devMode");
            assertThat(context.getEnvironment().getProperty("probe.file")).isEqualTo("application-staging.yml");
            assertThat(context.containsBean("devModeOnly")).isTrue();
        }
    }

    @Test
    void productionBeansAndTheProfilesOfSpringProfilesActive() {
        try (ConfigurableApplicationContext context = run("--UB_ENV=production", "--spring.profiles.active=extra")) {
            assertThat(context.getEnvironment().getActiveProfiles()).containsExactlyInAnyOrder("extra", "production");
            assertThat(context.containsBean("productionOnly")).isTrue();
            assertThat(context.containsBean("notProduction")).isFalse();
            assertThat(context.containsBean("devModeOnly")).isFalse();
        }
    }

    @Test
    void theSpringPropertiesWorkToo() {
        try (ConfigurableApplicationContext context = run("--unobase.environment=staging", "--unobase.dev-mode=on")) {
            assertThat(context.getEnvironment().getActiveProfiles()).containsExactlyInAnyOrder("staging", "devMode");
        }
    }

    @Test
    void devModeLoadsNoConfigFile() {
        // unobase-profiles/application-devMode.yml exists only to prove that it is never read.
        try (ConfigurableApplicationContext context = run("--UB_DEV_MODE=true")) {
            assertThat(context.getEnvironment().getActiveProfiles()).containsExactlyInAnyOrder("local", "devMode");
            assertThat(context.getEnvironment().getProperty("probe.file")).isEqualTo("application.yml");
        }
    }

    @Test
    void aConfigFileCantSetDevMode() {
        assertThatThrownBy(() -> runFrom("unobase-profiles-in-yml").close())
                .hasMessageContaining("Unobase: unobase.dev-mode is set in a config file")
                .hasMessageContaining("Set UB_ENV and UB_DEV_MODE as environment variables");
    }

    @Test
    void devModeMustBeABoolean() {
        assertThatThrownBy(() -> run("--UB_DEV_MODE=maybe").close()).hasMessageContaining("unobase.dev-mode");
    }

    @Test
    void theValuesReachTheSettings() {
        try (ConfigurableApplicationContext context = run("--UB_ENV=staging", "--UB_DEV_MODE=true")) {
            assertThat(context.getEnvironment().getProperty("unobase.environment")).isEqualTo("staging");
            assertThat(context.getEnvironment().getProperty("unobase.dev-mode", Boolean.class)).isTrue();
        }
    }

    @Test
    void anUnknownEnvironmentAddsNoProfile() {
        try (ConfigurableApplicationContext context = run("--UB_ENV=prod")) {
            assertThat(context.getEnvironment().getActiveProfiles()).isEmpty();
        }
    }
}
