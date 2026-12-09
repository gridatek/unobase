-- Local only: the company's apps that log in here (docs/auth/login-server.md). Each runs as its own project, on its own
-- port block: the shop is projects/shop (frontend 10300, backend 10301, its API the audience).
-- Its backend hears at once when a session ends here (back-channel logout), at its local address.
SELECT ub_auth.register_client(
    'shop',
    'Shop',
    ARRAY['http://localhost:10300/'],
    ARRAY['http://localhost:10300/'],
    'http://localhost:10301',
    backchannel_logout_uri => 'http://localhost:10301/auth/backchannel-logout'
);

-- The company's admin is an admin in the shop too: roles are per app.
SELECT ub_auth.grant_role(id, 'admin', 'shop') FROM ub_auth.users WHERE email = 'admin@accounts.localhost';

-- The helpdesk is projects/helpdesk (frontend 10400, backend 10401), the same way. Its agents are those given the agent
-- role there: the company's admin is one.
SELECT ub_auth.register_client(
    'helpdesk',
    'Helpdesk',
    ARRAY['http://localhost:10400/'],
    ARRAY['http://localhost:10400/'],
    'http://localhost:10401',
    backchannel_logout_uri => 'http://localhost:10401/auth/backchannel-logout'
);

SELECT ub_auth.grant_role(id, 'agent', 'helpdesk') FROM ub_auth.users WHERE email = 'admin@accounts.localhost';

-- An app of another company: the partner, projects/partner (frontend 10500, backend 10501). Not trusted: each user
-- allows it first, on the consent page here, and can take that back (docs/auth/login-server.md). No back-channel logout:
-- another company's app may not offer one.
SELECT ub_auth.register_client(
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
SELECT ub_auth.register_client(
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
INSERT INTO ub_auth.users (email, email_verified)
VALUES ('partner.admin@accounts.localhost', true)
ON CONFLICT (email) DO NOTHING;

INSERT INTO ub_auth.accounts (user_id, provider_id, account_id, password)
SELECT id, 'credential', id::text, a.password
FROM ub_auth.users,
     (SELECT password FROM ub_auth.accounts
      WHERE provider_id = 'credential'
        AND user_id = (SELECT id FROM ub_auth.users WHERE email = 'admin@accounts.localhost')) AS a
WHERE email = 'partner.admin@accounts.localhost'
ON CONFLICT (provider_id, account_id) DO NOTHING;

SELECT ub_auth.grant_role(id, 'admin', 'partner') FROM ub_auth.users WHERE email = 'partner.admin@accounts.localhost';
