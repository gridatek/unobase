package dev.monobase.starter.db;

import java.util.UUID;
import java.util.function.Function;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Runs database work with the right identity.
 *
 * <ul>
 *   <li>{@link #asCurrentUser} / {@link #asUser}: inside a transaction with
 *       {@code SET LOCAL ROLE authenticated|anon} and {@code app.user_id} set, so RLS applies.</li>
 *   <li>{@link #asSystem}: as the application's own database account, without a user. Explicit opt-in.</li>
 * </ul>
 *
 * Settings are transaction-local: they are wiped at commit/rollback, before the connection returns to the pool.
 */
public class MonobaseDb {

    private final JdbcClient jdbc;
    private final TransactionTemplate tx;

    public MonobaseDb(JdbcClient jdbc, TransactionTemplate tx) {
        this.jdbc = jdbc;
        this.tx = tx;
    }

    /** Runs {@code work} as the user of the current request ({@code anon} if not logged in). */
    public <T> T asCurrentUser(Function<JdbcClient, T> work) {
        return asUser(CurrentUser.get().map(CurrentUser::id).orElse(null), work);
    }

    /** Runs {@code work} as the given user ({@code anon} if {@code userId} is null). */
    public <T> T asUser(UUID userId, Function<JdbcClient, T> work) {
        return tx.execute(status -> {
            if (userId == null) {
                jdbc.sql("SET LOCAL ROLE anon").update();
            } else {
                jdbc.sql("SET LOCAL ROLE authenticated").update();
                jdbc.sql("SELECT set_config('app.user_id', ?, true)")
                        .param(userId.toString())
                        .query(String.class)
                        .single();
            }
            return work.apply(jdbc);
        });
    }

    /** Runs {@code work} as the application's database account, with no user. Use deliberately. */
    public <T> T asSystem(Function<JdbcClient, T> work) {
        return tx.execute(status -> work.apply(jdbc));
    }
}
