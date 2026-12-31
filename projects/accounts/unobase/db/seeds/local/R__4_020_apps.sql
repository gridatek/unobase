-- Local only: the company's apps that log in here (docs/auth/login-server.md). Each runs as its own project, on its own
-- port block: the shop is projects/shop (frontend 10300, backend 10301, its API the audience).
-- Its backend hears at once when a session ends here (back-channel logout), at its local address. Its dashboard
-- (projects/dashboard, on 10308) is the same client, at a second address.
SELECT ub.register_client(
    'shop',
    'Shop',
    ARRAY['http://localhost:10300/', 'http://localhost:10308/'],
    ARRAY['http://localhost:10300/', 'http://localhost:10308/'],
    'http://localhost:10301',
    backchannel_logout_uri => 'http://localhost:10301/api/auth/backchannel-logout'
);

-- The helpdesk is projects/helpdesk (frontend 10400, backend 10401, dashboard 10408), the same way.
SELECT ub.register_client(
    'helpdesk',
    'Helpdesk',
    ARRAY['http://localhost:10400/', 'http://localhost:10408/'],
    ARRAY['http://localhost:10400/', 'http://localhost:10408/'],
    'http://localhost:10401',
    backchannel_logout_uri => 'http://localhost:10401/api/auth/backchannel-logout'
);

-- The company's dashboards on one page, projects/meta-dashboard (frontend 11100, backend 11101), the same way.
SELECT ub.register_client(
    'meta-dashboard',
    'Meta dashboard',
    ARRAY['http://localhost:11100/'],
    ARRAY['http://localhost:11100/'],
    'http://localhost:11101',
    backchannel_logout_uri => 'http://localhost:11101/api/auth/backchannel-logout'
);

-- An app of another company: the partner, projects/partner (frontend 10500, backend 10501). Not trusted: each user
-- allows it first, on the consent page here, and can take that back (docs/auth/login-server.md). No back-channel logout:
-- another company's app may not offer one.
SELECT ub.register_client(
    'partner',
    'Partner Rewards',
    ARRAY['http://localhost:10500/'],
    ARRAY['http://localhost:10500/'],
    'http://localhost:10501',
    trusted => false,
    -- Without a back-channel logout, it keeps a token until it expires (a logout here, access taken back): 1 minute.
    access_token_seconds => 60
);

-- For the E2E tests, the partner's admin, and an admin of the shop only: made so by those apps' own seeds, which know
-- these ids. Log in as partner.admin@accounts.localhost, or shop.admin@accounts.localhost, with the company admin's
-- password, correct-horse-battery.
WITH made AS (
    INSERT INTO ub.users (id, name, email, email_verified)
    VALUES ('00000000-0000-4000-8000-000000000002', 'Partner admin', 'partner.admin@accounts.localhost', true),
           ('00000000-0000-4000-8000-000000000003', 'Shop admin', 'shop.admin@accounts.localhost', true)
    ON CONFLICT (email) DO NOTHING RETURNING id
)
INSERT INTO ub.accounts (user_id, provider_id, account_id, password, updated_at)
SELECT made.id, 'credential', made.id::text, a.password, now()
FROM made, ub.accounts a JOIN ub.users admin ON admin.id = a.user_id
WHERE a.provider_id = 'credential' AND admin.email = 'admin@accounts.localhost';
