-- Local only: the company's apps that log in here (docs/auth/login-server.md). Each runs as its own project, on its own
-- port block: the shop is projects/shop (frontend 10300, backend 10301, its API the audience).
-- Its backend hears at once when a session ends here (back-channel logout), at its local address.
SELECT ub.register_client(
    'shop',
    'Shop',
    ARRAY['http://localhost:10300/'],
    ARRAY['http://localhost:10300/'],
    'http://localhost:10301',
    backchannel_logout_uri => 'http://localhost:10301/api/auth/backchannel-logout'
);

-- The company's admin is an admin in the shop too: roles are per app.
SELECT ub.grant_role(id, 'admin', 'shop') FROM ub.user WHERE email = 'admin@accounts.localhost';

-- The helpdesk is projects/helpdesk (frontend 10400, backend 10401), the same way. Its agents are those given the agent
-- role there: the company's admin is one.
SELECT ub.register_client(
    'helpdesk',
    'Helpdesk',
    ARRAY['http://localhost:10400/'],
    ARRAY['http://localhost:10400/'],
    'http://localhost:10401',
    backchannel_logout_uri => 'http://localhost:10401/api/auth/backchannel-logout'
);

SELECT ub.grant_role(id, 'agent', 'helpdesk') FROM ub.user WHERE email = 'admin@accounts.localhost';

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

-- The partner's admin page, apart from its backend (projects/partner/admin-backend, 10508; docs/features/admin.md): a
-- client of its own (its admin-frontend.auth-client-id), back to /admin/. Its tokens are for the partner's API and carry
-- the partner's roles (app => 'partner'). Not trusted either: consent is per client, so a user is asked once for this
-- client, apart from the partner's (allowing or taking back one leaves the other as it is).
SELECT ub.register_client(
    'partner-admin',
    'Partner Rewards admin',
    ARRAY['http://localhost:10508/admin/'],
    ARRAY['http://localhost:10508/admin/'],
    'http://localhost:10501',
    trusted => false,
    app => 'partner'
);

-- The partner's admin, for the E2E tests: an admin there (the company's admin has no role at the partner). Log in as
-- partner.admin@accounts.localhost with the company admin's password, correct-horse-battery.
WITH made AS (
    INSERT INTO ub.user (name, email, "emailVerified") VALUES ('Partner admin', 'partner.admin@accounts.localhost', true)
    ON CONFLICT (email) DO NOTHING RETURNING id
)
INSERT INTO ub.account ("userId", "providerId", "accountId", password, "updatedAt")
SELECT made.id, 'credential', made.id::text, a.password, now()
FROM made, ub.account a JOIN ub.user admin ON admin.id = a."userId"
WHERE a."providerId" = 'credential' AND admin.email = 'admin@accounts.localhost';

SELECT ub.grant_role(id, 'admin', 'partner') FROM ub.user WHERE email = 'partner.admin@accounts.localhost';
