-- The login server (docs/login-server.md), local only: the demo's second app (docker compose --profile company-app)
-- logs in here. Its frontend at http://localhost:10108, its backend's API at http://localhost:10109 (the audience).
-- Harmless while UB_AUTH_LOGIN_SERVER is off.
SELECT ub_auth.register_client(
    'demo-two',
    'Demo two',
    ARRAY['http://localhost:10108/'],
    ARRAY['http://localhost:10108/'],
    'http://localhost:10109'
);
