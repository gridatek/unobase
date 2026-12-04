package dev.monobase.starter.db;

/**
 * Quoting helpers for SQL built from trusted catalog/config values.
 */
public final class Sql {

    private Sql() {
    }

    /** Quotes an identifier: {@code my"name} becomes {@code "my""name"}. */
    public static String ident(String name) {
        return "\"" + name.replace("\"", "\"\"") + "\"";
    }

    /** Quotes a string literal: {@code it's} becomes {@code 'it''s'}. */
    public static String literal(String value) {
        return "'" + value.replace("'", "''") + "'";
    }
}
