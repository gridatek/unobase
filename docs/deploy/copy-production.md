# A copy of production on your machine

> Status: built. `unobase pull` replaces your local database with a copy of another environment's, without its personal data. It only reads there.

See also: [backups.md](backups.md) · [cli.md](../get-started/cli.md) · [migrations.md](../database/migrations.md)

A bug that only production's data shows, a slow page, a migration to try on real rows: with a copy, you work on them at home. Not with your users' names, addresses and phone numbers, though.

In the Unobase folder, with the services running (`npx unobase up`):

```bash
SHOP_DB_MIGRATION_PASSWORD='…' npx unobase pull --env production
```

The address and the account are the environment's own, from `unobase.yaml`, and the secret is the one its migrate job has. In PowerShell: `$env:SHOP_DB_MIGRATION_PASSWORD = '…'`, then the command.

## 1. Say what takes the personal data's place

The first time, it stops and lists the columns that may hold personal data: every text, document (`jsonb`) or list that isn't one of a few fixed values. With the lines to paste in `unobase.yaml`:

```yaml
pull:
  replace:
    public.customers:
      name: "'name ' || id"
      email: "'user-' || id || '@example.com'"
      phone: null
    public.products:
      title: "'title ' || id"
```

As they are, they replace everything. Change them as you want:

- **It is SQL**, for each row: `'Customer ' || id`. A text is in single quotes, inside YAML's double ones. `null` leaves it empty.
- **To copy a column as it is, write its own name:** `title: title`. A product's title is nobody's secret, and your pages look better with it. Do the same for a word that your code reads, such as the `role` and the `status` of a plugin's tables: `role: role`.
- **It must fit the column:** two customers can't have the same email when it is `UNIQUE`, and a `CHECK` still applies. Give a value that depends on the `id`.

It is your team's list, in Git: a new column that nobody said anything about stops the next copy, until somebody does.

**What it can't see:** numbers and dates are copied without asking, but for a few names (`birth_date`, `salary`, `latitude`…). A table with a customer number that means something elsewhere, or the date of a medical visit: write that column yourself.

**A table you don't need,** or too large: its rows stay there.

```yaml
pull:
  empty:
    - public.page_views
```

A row of another table can't name one that isn't copied: the copy fails, and says which. Leave that table empty too, or put `null` in its column.

## 2. Say yes

Before it changes anything, it says what it reads, what it deletes, what gets new values and what is copied as it is:

```
A copy of production's database on this machine. Check the columns copied as they are for personal data.
  Read only        shop at db.example.com:5432 (production)
  Replaced         shop at localhost:10202 (this machine): everything in it is deleted
  New values       public.customers (name, email, phone), ub.files (name, store), ub.users (name, email, image…)
  Copied as it is  public.customers (id), public.products (id, title), ub.users (id, email_verified…)
  Left empty       public.page_views, passwords, sessions, jobs and all that Unobase keeps besides users and files
Type yes to go on:
```

- **Review every column under "Copied as it is"**, including numbers and dates. Those values arrive unchanged. For columns you replace, the source server evaluates your SQL before sending the results. Check that the expressions remove the data you intended to leave behind.
- **It can't write in production:** the transaction is read-only, and no option copies the other way. Settings that name the same database twice are refused.
- **The swap is atomic.** The command builds a separate database, then renames both databases in a single transaction. If the swap fails, your original keeps its name. Once the swap succeeds, the command removes the old database and warns if cleanup fails.
- **Your branch's migrations run on it.** The tables are first made as production has them; then come the migrations that aren't there yet, your functions and your local seeds. A migration that production's rows would refuse fails here first.
- **Production must have run your files:** when it is ahead of your branch, it says which migrations are missing. `git pull` first.

## What Unobase does with its own tables

| | In the copy |
|---|---|
| `ub.users` | The same ids, roles, locale and dates. New name and email (`<id>@example.com`), no picture, no ban reason, two-factor off |
| `ub.files` | The same ids, sizes and owners. New name (`file-1a2b3c4d.pdf`), and **no content**: a download fails, a picture is missing. Deleting one here deletes nothing there |
| Passwords, sessions, passkeys, two-factor secrets, login providers' tokens | Never copied |
| Jobs and push subscriptions | Never copied: your machine would send your users emails and notifications a second time |
| Realtime events, the [audit log](../database/audit-log.md), what is left of a login server's apps | Never copied |
| A column you added to `ub.users`, a [plugin's tables](../auth/plugins.md) | Yours: it asks about them, as for your own tables |

## Logging in

Nobody's password was copied. Log in as a user of your [local seeds](../database/database-structure.md#seeds--development-and-test-data-repeatable-never-in-production), which are there too. Or as one of production's: find their new address, use "forgot password" in your app, and the link is in [Mailpit](../features/email.md#local-mailpit).

```bash
npx unobase compose exec postgres psql -c "SELECT email, role FROM ub.users LIMIT 10"
```

## An account that only reads

The owner's password on a laptop can do anything to production. Better, once, as the owner of the database:

```sql
CREATE ROLE shop_copy LOGIN PASSWORD '…' BYPASSRLS IN ROLE pg_read_all_data;
```

`BYPASSRLS`, because your policies would hide rows from it: the copy is refused then, never made with a part of them. A host that doesn't let you give it leaves only the owner's account.

Let `unobase.yaml` take the account from the variables, the owner's by default:

```yaml
db:
  migration-user: ${SHOP_DB_MIGRATION_USER:shop_owner}
```

```bash
SHOP_DB_MIGRATION_USER=shop_copy SHOP_DB_MIGRATION_PASSWORD='…' npx unobase pull --env production
```

## A database your machine can't reach

When only the server can, go through it with SSH, in another terminal:

```bash
ssh -N -L 6432:<the database, as the server names it>:5432 you@<the server>
```

The database is then at `localhost:6432`. Let `unobase.yaml` take its address from the variables too:

```yaml
db:
  host: ${SHOP_DB_HOST:db.example.com}
  port: ${SHOP_DB_PORT:5432}
  ssl: ${SHOP_DB_SSL:verify-full}
```

```bash
SHOP_DB_HOST=localhost SHOP_DB_PORT=6432 SHOP_DB_SSL=require SHOP_DB_MIGRATION_PASSWORD='…' npx unobase pull --env production
```

`require`, because the certificate has the server's name, not `localhost`. SSH already checks who is at the other end.
