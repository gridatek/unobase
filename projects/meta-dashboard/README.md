# meta-dashboard

**The dashboards of all your projects on one page, with one login.** It only lists them: each project keeps its own
[dashboard](../dashboard), which works without this page. Not needed with one project.

```text
My projects                        admin@accounts.localhost
  Dashboard    local · staging · production    asks for its own login
  Helpdesk     local · staging · production
  Shop         local · staging · production
```

- **One login:** the user logs in on the company's login server, [`accounts`](../accounts), once
  ([external mode](../../docs/auth/external-auth.md)). The [shop](../shop)'s and the [helpdesk](../helpdesk)'s dashboards log in
  there too, so they open without asking.
- **A project with its own users** (`own_login`) is in the list too, and asks for its own login: here, `projects/dashboard`.
- **Who sees what:** the admins of this page see every project, the others those they were given. A login alone shows
  nothing. The tables' policies say so (`unobase/db/migrations/V1__create_projects.sql`).
- **It holds no data of the projects, and no key to them:** their names, their addresses, and who may open them.
- **It gives no rights in a project:** the link opens its dashboard, and each project still says who its admins are.
- **An account that opens several projects** is worth a second step at every login: turn
  [two-factor](../../docs/auth/two-factor.md) on at the login server.

Its page is `frontend/src/app/app.ts`, with the dashboards' look (`projects/dashboard/frontend/src/theme.css`); its list, the SQL
function `fn.my_projects`.

## Add a project

With SQL, in this project's database: `psql`, or a migration. No page and no request can change the list.

```sql
INSERT INTO public.projects (id, name) VALUES ('shop', 'Shop');
INSERT INTO public.environments (project_id, name, url) VALUES
    ('shop', 'staging', 'https://admin.shop.staging.company.com'),
    ('shop', 'production', 'https://admin.shop.company.com');
```

And who sees it, once they have logged in here:

```sql
-- Every project:
SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'ada@company.com';
-- The shop only:
INSERT INTO public.project_admins (project_id, user_id) SELECT 'shop', id FROM ub.users WHERE email = 'bob@company.com';
```

For one login, its dashboard logs in on the same login server
([how](../dashboard/README.md#the-dashboards-of-the-shop-and-the-helpdesk)).

## Run it

Start [`accounts`](../accounts) first, then:

```bash
npx nx dev meta-dashboard-backend     # the services in Docker, the migrations, then the backend
npx nx serve meta-dashboard-frontend  # the frontend, in another terminal
```

- The page: http://localhost:11100
- API: http://localhost:11101

Log in with the password `correct-horse-battery`, as `admin@accounts.localhost`, who sees every project, or
`shop.admin@accounts.localhost`, who sees the shop only. To open their dashboards, start [them](../dashboard/README.md#the-dashboards-of-the-shop-and-the-helpdesk)
too, with their projects' backends.

Its browser tests are in [`company-e2e`](../company-e2e) (`tests/meta-dashboard.spec.ts`).
