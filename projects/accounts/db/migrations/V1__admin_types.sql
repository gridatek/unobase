-- What the admins' functions answer (functions/R__1_020_admin.sql): composite types, since functions returning TABLE
-- aren't exposed at /rpc.

CREATE TYPE private.app AS (
    client_id text,
    name      text,
    trusted   boolean,
    disabled  boolean
);

CREATE TYPE private.user_app_roles AS (
    id        uuid,
    email     text,
    -- [{"app": "shop", "role": "admin"}, …]
    app_roles jsonb
);
