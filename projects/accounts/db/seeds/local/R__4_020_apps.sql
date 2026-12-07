-- Local only: the company's apps that log in here (docs/login-server.md). Each runs as its own project, on its own
-- port block: the shop is projects/shop (frontend 10300, backend 10301, its API the audience).
-- Its backend hears at once when a session ends here (back-channel logout). This backend reaches it through the host
-- (host.docker.internal): in Docker, and in dev mode with Docker Desktop.
SELECT ub_auth.register_client(
    'shop',
    'Shop',
    ARRAY['http://localhost:10300/'],
    ARRAY['http://localhost:10300/'],
    'http://localhost:10301',
    backchannel_logout_uri => 'http://host.docker.internal:10301/auth/backchannel-logout'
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
    backchannel_logout_uri => 'http://host.docker.internal:10401/auth/backchannel-logout'
);

SELECT ub_auth.grant_role(id, 'agent', 'helpdesk') FROM ub_auth.users WHERE email = 'admin@accounts.localhost';
