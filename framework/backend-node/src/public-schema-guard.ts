import type { Sql } from './db.ts';

/** The names of tables found in the `public` schema, which may only hold exposed functions. */
export async function findPublicTables(sql: Sql): Promise<string[]> {
  const rows = await sql<{ relname: string }[]>`
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    ORDER BY c.relname`;
  return rows.map((row) => row.relname);
}

/** Throws if any table exists in the `public` schema (the Node version of PublicSchemaGuard.java). */
export async function checkPublicSchema(sql: Sql): Promise<void> {
  const tables = await findPublicTables(sql);
  if (tables.length > 0) {
    throw new Error(
      "Monobase refuses to start: tables are not allowed in the 'public' schema " +
        "(only exposed functions go there). Move these tables to 'private' or another schema: " +
        tables.join(', '),
    );
  }
}
