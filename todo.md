# To do

Open questions, to decide later. None is urgent.

- [ ] **API functions stay in `functions/`:** enforce it with a check, or is the rule in [the docs](docs/database/database-structure.md) enough?
- [ ] **The demo's triggers:** move them from `functions/` to `migrations/`, as they belong to the schema? They are in `R__2_070_projects_realtime.sql` and `R__2_080_project_jobs.sql` (`projects/demo/unobase/db/functions/`).
- [ ] **`unobase new`:** a command for the repeatable files of `migrations/` (`R__1_<order>_<name>.sql`)?
