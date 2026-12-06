-- Authentication tables (framework migration: never edited once released, see docs/migrations.md).
-- See docs/authentication.md. They are Better Auth's core tables (docs/better-auth.md), with our names: the backend
-- maps them (modelName, fields) and a test checks them against Better Auth's own schema. A column added here must have
-- a default, or Better Auth's inserts fail.

CREATE SCHEMA IF NOT EXISTS ub_auth;

CREATE TABLE ub_auth.users (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Better Auth requires a name; signup doesn't ask for one yet.
    name           text        NOT NULL DEFAULT '',
    email          text        NOT NULL UNIQUE,
    -- True once the user opened the link of the verification email (or of a password reset).
    email_verified boolean     NOT NULL DEFAULT false,
    image          text,
    -- Two-factor authentication is on: a code is asked after the password or the email code (docs/two-factor.md).
    two_factor_enabled boolean NOT NULL DEFAULT false,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Logged-in sessions. The token is stored as given to the client: Better Auth has no option to hash it (decided in
-- docs/better-auth.md).
CREATE TABLE ub_auth.sessions (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    token      text        NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    ip_address text,
    user_agent text,
    -- The session passed a second step: a two-factor code, or a passkey login (docs/two-factor.md).
    two_factor boolean     NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sessions_user_id_idx ON ub_auth.sessions (user_id);

-- The ways a user logs in: provider_id 'credential' holds the password hash (scrypt); later, one row per social
-- provider (docs/social-login.md).
CREATE TABLE ub_auth.accounts (
    id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                  uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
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

CREATE INDEX accounts_user_id_idx ON ub_auth.accounts (user_id);
