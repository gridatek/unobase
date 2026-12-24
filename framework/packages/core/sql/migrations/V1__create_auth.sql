CREATE SCHEMA IF NOT EXISTS ub;
CREATE SCHEMA IF NOT EXISTS fn;

CREATE TABLE ub.users (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name           text        NOT NULL DEFAULT '',
    email          text        NOT NULL UNIQUE,
    email_verified boolean     NOT NULL DEFAULT false,
    image          text,
    two_factor_enabled boolean NOT NULL DEFAULT false,
    role           text        NOT NULL DEFAULT 'user' CHECK (role ~ '^([a-z][a-z0-9_]{0,62}(,[a-z][a-z0-9_]{0,62})*)?$'),
    banned         boolean     NOT NULL DEFAULT false,
    ban_reason     text,
    ban_expires    timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ub.sessions (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    token      text        NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    ip_address text,
    user_agent text,
    two_factor boolean     NOT NULL DEFAULT false,
    impersonated_by uuid   REFERENCES ub.users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sessions_user_id_idx ON ub.sessions (user_id);

CREATE TABLE ub.accounts (
    id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                  uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    provider_id              text        NOT NULL,
    account_id               text        NOT NULL,
    password                 text,
    access_token             text,
    refresh_token            text,
    id_token                 text,
    access_token_expires_at  timestamptz,
    refresh_token_expires_at timestamptz,
    scope                    text,
    created_at               timestamptz NOT NULL DEFAULT now(),
    updated_at               timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider_id, account_id)
);

CREATE INDEX accounts_user_id_idx ON ub.accounts (user_id);

CREATE TABLE ub.verifications (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    identifier text        NOT NULL,
    value      text        NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX verifications_identifier_idx ON ub.verifications (identifier);

CREATE TABLE ub.rate_limits (
    id           uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
    key          text    NOT NULL UNIQUE,
    count        integer NOT NULL,
    last_request bigint  NOT NULL
);

CREATE TABLE ub.passkeys (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    credential_id text        NOT NULL UNIQUE,
    public_key    text        NOT NULL,
    counter       bigint      NOT NULL DEFAULT 0,
    device_type   text        NOT NULL,
    backed_up     boolean     NOT NULL DEFAULT false,
    transports    text,
    name          text,
    aaguid        text,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX passkeys_user_id_idx ON ub.passkeys (user_id);

CREATE TABLE ub.two_factors (
    id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                   uuid        NOT NULL UNIQUE REFERENCES ub.users (id) ON DELETE CASCADE,
    secret                    text        NOT NULL,
    backup_codes              text        NOT NULL,
    verified                  boolean     NOT NULL DEFAULT false,
    failed_verification_count integer     NOT NULL DEFAULT 0,
    locked_until              timestamptz
);
