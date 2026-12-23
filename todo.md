# To do

Open questions, to decide later. None is urgent.

- [ ] **API functions stay in `functions/`:** enforce it with a check, or is the rule in [the docs](docs/database/database-structure.md) enough?
- [ ] **The demo's triggers:** move them from `functions/` to `migrations/`, as they belong to the schema? They are in `R__2_070_projects_realtime.sql` and `R__2_080_project_jobs.sql` (`projects/demo/unobase/db/functions/`).
- [ ] **`unobase new`:** a command for the repeatable files of `migrations/` (`R__1_<order>_<name>.sql`)?

## Before 1.0

- [ ] **Benchmarks:** there are none. How much time does Unobase add to a SQL function's call? How many calls, open event streams and jobs can one instance handle? A script in `tools/`, and its results in the docs with the machine they come from?
- [ ] **What a version promises:** written already: [what your backend may import](docs/get-started/backend.md#versions), [how to upgrade](docs/get-started/backend.md#upgrading), and that [released framework migrations are never edited](docs/database/migrations.md#the-frameworks-sql) from 1.0 on. To decide: does a breaking change wait for a major version? How long does an old form keep working? Which versions get security fixes, and for how long?
- [ ] **A security review by someone else:** login and the login server, who may call and see what (`@public`, row-level security), files. And where does someone report a problem in private? There is no `SECURITY.md`, and GitHub's private reporting is off.
- [ ] **An app with real users:** the example apps are tested end to end, but nobody depends on them. Which app goes first: deployed, upgraded from one version to the next, and restored from a backup?
