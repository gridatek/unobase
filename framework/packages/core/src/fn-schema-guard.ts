import type { Sql } from './db.ts';

/** Throws if a table exists in the `fn` schema, which holds only the API's functions. */
export async function checkFnSchema(sql: Sql): Promise<void> {
  const tables = await sql<{ relname: string }[]>`
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'fn' AND c.relkind IN ('r', 'p')
    ORDER BY c.relname`;
  if (tables.length > 0) {
    throw new Error(
      "Unobase refuses to start: tables are not allowed in the 'fn' schema (only the API's functions go there). " +
        `Move these tables to 'public' or another schema: ${tables.map((row) => row.relname).join(', ')}`,
    );
  }
}
