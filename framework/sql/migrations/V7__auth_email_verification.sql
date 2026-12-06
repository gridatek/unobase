-- Email verification, password reset, rate limits, passkeys, two-factor and the login server (framework migration: never
-- edited once released, see docs/migrations.md). See docs/authentication.md. Better Auth's tables (docs/better-auth.md), with our names.

-- One-time links sent by email, with an expiry. The verification link's token is stored as its SHA-256
-- (identifier 'verify-email:<sha256>', value {"userId", "email"}); the reset link's as Better Auth stores it
-- (identifier 'reset-password:<token>', value the user id).
CREATE TABLE ub_auth.verifications (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    identifier text        NOT NULL,
    value      text        NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX verifications_identifier_idx ON ub_auth.verifications (identifier);

-- Better Auth's rate limits, in the database so they hold across backend instances.
CREATE TABLE ub_auth.rate_limits (
    id           uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
    key          text    NOT NULL UNIQUE,
    count        integer NOT NULL,
    last_request bigint  NOT NULL
);

-- Passkeys (docs/passwordless.md): a user's WebAuthn public keys, Better Auth's passkey table with our names. The
-- private key stays on the device. counter: the signature counter the device sent last (0: synced passkeys).
CREATE TABLE ub_auth.passkeys (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    credential_id text        NOT NULL UNIQUE,
    public_key    text        NOT NULL,
    counter       bigint      NOT NULL DEFAULT 0,
    device_type   text        NOT NULL,
    backed_up     boolean     NOT NULL DEFAULT false,
    transports    text,
    name          text,
    aaguid        text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_used_at  timestamptz
);

CREATE INDEX passkeys_user_id_idx ON ub_auth.passkeys (user_id);

-- Two-factor authentication (docs/two-factor.md): Better Auth's table with our names. One row per user; verified false
-- while being set up. The authenticator app's secret and the recovery codes are encrypted with UB_AUTH_SECRET. Failed
-- codes count toward a lock of the account's second step.
CREATE TABLE ub_auth.two_factors (
    id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                   uuid        NOT NULL UNIQUE REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    secret                    text        NOT NULL,
    backup_codes              text        NOT NULL,
    verified                  boolean     NOT NULL DEFAULT false,
    failed_verification_count integer     NOT NULL DEFAULT 0,
    locked_until              timestamptz
);

-- The login server (docs/login-server.md): this app signs tokens for the company's other apps, with Better Auth's
-- oauth-provider and jwt plugins. Their tables, with our names. Arrays are jsonb, as Better Auth stores them.

-- The keys tokens are signed with (jwt plugin). The private key is encrypted with UB_AUTH_SECRET; the public keys are
-- served at /auth/jwks.
CREATE TABLE ub_auth.jwks (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    public_key  text        NOT NULL,
    private_key text        NOT NULL,
    alg         text,
    crv         text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz
);

-- The apps that log in here, registered from SQL with ub_auth.register_client(). Public clients (no secret), PKCE,
-- trusted (no consent page).
CREATE TABLE ub_auth.oauth_clients (
    id                                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id                           text        NOT NULL UNIQUE,
    client_secret                       text,
    client_discovery_id                 text,
    disabled                            boolean     DEFAULT false,
    skip_consent                        boolean,
    enable_end_session                  boolean,
    subject_type                        text,
    scopes                              jsonb,
    client_credentials_scopes           jsonb,
    user_id                             uuid        REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    name                                text,
    uri                                 text,
    icon                                text,
    contacts                            jsonb,
    tos                                 text,
    policy                              text,
    software_id                         text,
    software_version                    text,
    software_statement                  text,
    redirect_uris                       jsonb       NOT NULL,
    post_logout_redirect_uris           jsonb,
    backchannel_logout_uri              text,
    backchannel_logout_session_required boolean,
    token_endpoint_auth_method          text,
    application_type                    text,
    jwks                                text,
    jwks_uri                            text,
    grant_types                         jsonb,
    response_types                      jsonb,
    require_pkce                        boolean,
    dpop_bound_access_tokens            boolean     DEFAULT false,
    reference_id                        text,
    metadata                            jsonb,
    created_at                          timestamptz DEFAULT now(),
    updated_at                          timestamptz DEFAULT now()
);

CREATE INDEX oauth_clients_user_id_idx ON ub_auth.oauth_clients (user_id);

-- The APIs tokens are made for (their audience, the `resource` an app asks for): one per app's backend.
CREATE TABLE ub_auth.oauth_resources (
    id                               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    identifier                       text        NOT NULL UNIQUE,
    name                             text        NOT NULL,
    access_token_ttl                 integer,
    refresh_token_ttl                integer,
    signing_algorithm                text,
    signing_key_id                   text,
    allowed_scopes                   jsonb,
    custom_claims                    jsonb,
    dpop_bound_access_tokens_required boolean    DEFAULT false,
    disabled                         boolean     DEFAULT false,
    policy_version                   integer     DEFAULT 1,
    metadata                         jsonb,
    created_at                       timestamptz DEFAULT now(),
    updated_at                       timestamptz DEFAULT now()
);

-- Which app may ask for which API's tokens.
CREATE TABLE ub_auth.oauth_client_resources (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id   text        NOT NULL REFERENCES ub_auth.oauth_clients (client_id) ON DELETE CASCADE,
    resource_id text        NOT NULL REFERENCES ub_auth.oauth_resources (identifier) ON DELETE CASCADE,
    metadata    jsonb,
    created_at  timestamptz DEFAULT now(),
    UNIQUE (client_id, resource_id)
);

CREATE INDEX oauth_client_resources_resource_id_idx ON ub_auth.oauth_client_resources (resource_id);

-- Refresh tokens, stored hashed. Gone with the login server's session (ON DELETE CASCADE, where Better Auth would keep
-- them): logging out there, by any way, logs the user out of every app at its next refresh.
CREATE TABLE ub_auth.oauth_refresh_tokens (
    id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    token                     text        NOT NULL UNIQUE,
    client_id                 text        NOT NULL REFERENCES ub_auth.oauth_clients (client_id) ON DELETE CASCADE,
    session_id                uuid        REFERENCES ub_auth.sessions (id) ON DELETE CASCADE,
    user_id                   uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    reference_id              text,
    authorization_code_id     text,
    resources                 jsonb,
    requested_user_info_claims jsonb,
    scopes                    jsonb       NOT NULL,
    expires_at                timestamptz,
    revoked                   timestamptz,
    rotated_at                timestamptz,
    rotation_replay_response  text,
    rotation_replay_expires_at timestamptz,
    auth_time                 timestamptz,
    confirmation              jsonb,
    created_at                timestamptz DEFAULT now()
);

CREATE INDEX oauth_refresh_tokens_client_id_idx ON ub_auth.oauth_refresh_tokens (client_id);
CREATE INDEX oauth_refresh_tokens_session_id_idx ON ub_auth.oauth_refresh_tokens (session_id);
CREATE INDEX oauth_refresh_tokens_user_id_idx ON ub_auth.oauth_refresh_tokens (user_id);
CREATE INDEX oauth_refresh_tokens_authorization_code_id_idx ON ub_auth.oauth_refresh_tokens (authorization_code_id);

-- Opaque access tokens, stored hashed: only for a token asked without an API (`resource`). The apps' tokens are JWTs,
-- never stored.
CREATE TABLE ub_auth.oauth_access_tokens (
    id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    token                     text        UNIQUE,
    client_id                 text        NOT NULL REFERENCES ub_auth.oauth_clients (client_id) ON DELETE CASCADE,
    session_id                uuid        REFERENCES ub_auth.sessions (id) ON DELETE CASCADE,
    user_id                   uuid        REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    reference_id              text,
    authorization_code_id     text,
    resources                 jsonb,
    requested_user_info_claims jsonb,
    refresh_id                uuid        REFERENCES ub_auth.oauth_refresh_tokens (id) ON DELETE CASCADE,
    scopes                    jsonb       NOT NULL,
    expires_at                timestamptz,
    revoked                   timestamptz,
    confirmation              jsonb,
    created_at                timestamptz DEFAULT now()
);

CREATE INDEX oauth_access_tokens_client_id_idx ON ub_auth.oauth_access_tokens (client_id);
CREATE INDEX oauth_access_tokens_session_id_idx ON ub_auth.oauth_access_tokens (session_id);
CREATE INDEX oauth_access_tokens_user_id_idx ON ub_auth.oauth_access_tokens (user_id);
CREATE INDEX oauth_access_tokens_authorization_code_id_idx ON ub_auth.oauth_access_tokens (authorization_code_id);
CREATE INDEX oauth_access_tokens_refresh_id_idx ON ub_auth.oauth_access_tokens (refresh_id);

-- Consents given to apps. Unused while every app is trusted (skip_consent), kept for Better Auth.
CREATE TABLE ub_auth.oauth_consents (
    id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id                 text        NOT NULL REFERENCES ub_auth.oauth_clients (client_id) ON DELETE CASCADE,
    user_id                   uuid        REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    reference_id              text,
    resources                 jsonb,
    requested_user_info_claims jsonb,
    scopes                    jsonb       NOT NULL,
    created_at                timestamptz DEFAULT now(),
    updated_at                timestamptz DEFAULT now()
);

CREATE INDEX oauth_consents_client_id_idx ON ub_auth.oauth_consents (client_id);
CREATE INDEX oauth_consents_user_id_idx ON ub_auth.oauth_consents (user_id);

-- Client assertions already used (private_key_jwt clients, against replays). Unused by public clients.
CREATE TABLE ub_auth.oauth_client_assertions (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    expires_at timestamptz NOT NULL
);

-- External mode (docs/external-auth.md): the login server's sessions that ended, told by back-channel logout. Tokens of
-- such a session (`sid`), or of a user (`subject`, the token's `sub`) issued before `ended_at`, are refused until
-- `expires_at`, by then expired themselves.
CREATE TABLE ub_auth.ended_sessions (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    sid        text,
    subject    text,
    ended_at   timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    CHECK (sid IS NOT NULL OR subject IS NOT NULL)
);

CREATE INDEX ended_sessions_expires_at_idx ON ub_auth.ended_sessions (expires_at);
