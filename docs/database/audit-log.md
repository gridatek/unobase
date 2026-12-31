# Audit log

Who changed an order's price, when, and what it was before. One line for each table to follow, and PostgreSQL keeps it with the change, whatever made it: a SQL function, your backend, a job.

See also: [database-structure.md](database-structure.md) · [authentication.md](../auth/authentication.md) · [admin.md](../features/admin.md)

## Follow a table

In a migration, or in a file of `unobase/db/functions/`:

```sql
SELECT ub.audit_changes('public.orders', ignored_columns => ARRAY['updated_at']);
```

Each change of a row is then an entry of `ub.audit_log`, in the same transaction: undone with it, or kept with it.

| Column | |
|---|---|
| `created_at` | When: the same for all the changes of a transaction |
| `table_name`, `row_key` | Which row: `public.orders`, and its primary key by name, `{"id": 42}` |
| `new_row_key` | Its primary key after the change, when it changed. Null otherwise |
| `change` | `insert`, `update` or `delete` |
| `old_values`, `new_values` | The columns that changed: `{"status": "new"}`, then `{"status": "paid"}`. The whole row for a new one, or a deleted one |
| `user_id` | Who was calling. Null for the application (a job of the system, a migration, `asSystem`), or a visitor |
| `impersonated_by` | The admin who was [acting as this user](../features/admin.md#the-users), else null |

- **`ignored_columns`** are never written in the log, and changing them alone is no entry. For what always changes (`updated_at`), what is large, and **what must not be copied: a secret, or personal data you don't need there**.
- **The table needs a primary key,** which says which row it was. Not a `DEFERRABLE` one: two rows may have the same for a while.
- **Call it again** to change the ignored columns: the last call counts. After renaming, removing or replacing one of them, or a column of the key, writes are refused until you do: another column could have its name, and what was left out would be in the log.
- **A partitioned table** is followed whole, by its own name. An update that moves a row to another partition is a `delete` and an `insert`, as PostgreSQL does it.
- **A table renamed** has its new name in its next entries. In the same migration: `UPDATE ub.audit_log SET table_name = 'public.sales' WHERE table_name = 'public.orders'`.
- **To stop:** `DROP TRIGGER audit_changes ON public.orders`. What is in the log stays.
- **Each write is then two.** Follow what someone may ask about one day (orders, prices, rights), not every table.

## Read it

`ub.row_history` gives the changes of a row, the newest first. It answers anyone who calls it, so **your function checks who may read it**:

```sql
-- unobase/db/functions/R__2_030_order_history.sql
CREATE OR REPLACE FUNCTION fn.order_history(order_id uuid)
RETURNS TABLE (created_at timestamptz, change text, old_values jsonb, new_values jsonb, changed_by text)
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    PERFORM ub.has_role_or_throw('admin');
    RETURN QUERY
        SELECT h.created_at, h.change, h.old_values, h.new_values, ub.user_email(h.user_id, 'admin')
        FROM ub.row_history('public.orders', jsonb_build_object('id', order_id)) h;
END;
$$;
```

In Node, the same:

```ts
ub.hasRoleOrThrow('admin');
const changes = await ub.rowHistory('public.orders', { id: orderId });
// [{ createdAt, change: 'update', oldValues: { status: 'new' }, newValues: { status: 'paid' }, userId, impersonatedBy, … }]
```

- **When a row's key changes,** its history goes on: with the new key you get what came before too, under the former one.
- **The key's values are JSON's:** `{ id: 42 }` for a `bigint`, not `'42'`. In Node, past 2^53, give a BigInt (`{ id: 9007199254740993n }`). Such a number is a text in the answer: JavaScript would round it.
- **A key of several columns** may be given in part: `{ project_id: 1 }` gives the changes of all the members of a project. `{}` gives the whole table's.
- **Anything else** (what a user did, the last changes everywhere) is a query on `ub.audit_log`, as the application: `ub.db.asSystem`, after checking the role.

## Who can change it

Nobody rewrites the log. The trigger alone adds entries, and only the migration account puts it on a table. The backend's account can read them and delete them, not change one nor add one, and a request reaches none of it but through `ub.row_history`. The migration account owns the table, as every other.

**It trusts your backend:** the backend says who is calling, and may delete. It isn't a proof against someone who took over the server.

- **It grows forever,** unless you say how long to keep it, with a [scheduled job](../features/jobs.md#schedules):

  ```sql
  CREATE OR REPLACE FUNCTION ub.job_clean_audit_log(payload jsonb)
  RETURNS void
  LANGUAGE sql
  AS $$
      DELETE FROM ub.audit_log WHERE created_at < now() - interval '1 year'
  $$;
  SELECT ub.schedule_job('clean_audit_log', '0 3 * * *', 'clean_audit_log');
  ```

- **It outlives the account.** When a user is deleted, their id stays, and so does what the log has of their rows. If you must forget them, delete these entries too.
- **`TRUNCATE` isn't in it.** Only the migration account can do it.
- **What a job does later** for a user is theirs: it doesn't say that an admin was acting as them when it was enqueued.

## Code and tests

The table is in `framework/packages/core/sql/migrations/V16__create_audit_log.sql`, the functions in `functions/R__2_030_audit_log.sql`. Tests, on a real PostgreSQL: `framework/packages/core/test/audit.it.ts`, and `framework/packages/auth/test/admin.it.ts` for an admin acting as a user.
