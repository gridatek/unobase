-- Local only: three of this repository's projects. In production, the same rows with psql, or in a migration.
INSERT INTO public.projects (id, name, own_login) VALUES
    ('shop', 'Shop', false),
    ('helpdesk', 'Helpdesk', false),
    ('dashboard', 'Dashboard', true)
ON CONFLICT (id) DO UPDATE SET name = excluded.name, own_login = excluded.own_login;

-- The addresses their dashboards have in projects/dashboard/frontend/src/app/environments*.ts.
INSERT INTO public.environments (project_id, name, url) VALUES
    ('shop', 'local', 'http://localhost:10308'),
    ('shop', 'staging', 'https://admin.shop.staging.company.com'),
    ('shop', 'production', 'https://admin.shop.company.com'),
    ('helpdesk', 'local', 'http://localhost:10408'),
    ('helpdesk', 'staging', 'https://admin.helpdesk.staging.company.com'),
    ('helpdesk', 'production', 'https://admin.helpdesk.company.com'),
    ('dashboard', 'local', 'http://localhost:10700'),
    ('dashboard', 'staging', 'https://dashboard.staging.example.com'),
    ('dashboard', 'production', 'https://dashboard.example.com')
ON CONFLICT (project_id, name) DO UPDATE SET url = excluded.url;
