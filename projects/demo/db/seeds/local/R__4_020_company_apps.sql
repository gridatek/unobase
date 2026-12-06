-- The login server (docs/login-server.md), local only: the demo's second app (docker compose --profile company-app)
-- logs in here. Its frontend at http://localhost:10108, its backend's API at http://localhost:10109 (the audience).
-- Its backend hears at once when a session ends here (back-channel logout), at its address in Compose.
-- Harmless while UB_AUTH_LOGIN_SERVER is off.
SELECT ub_auth.register_client(
    'demo-two',
    'Demo two',
    ARRAY['http://localhost:10108/'],
    ARRAY['http://localhost:10108/'],
    'http://localhost:10109',
    backchannel_logout_uri => 'http://backend-two:8080/auth/backchannel-logout'
);

-- Roles are per app: the demo's admin (R__4_010_admin.sql) is an admin in the second app too.
SELECT ub_auth.grant_role(id, 'admin', 'demo-two') FROM ub_auth.users WHERE email = 'admin@demo.localhost';
