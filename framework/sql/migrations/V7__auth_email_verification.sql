-- Email verification, password reset, rate limits, passkeys and two-factor (framework migration: never edited once
-- released, see docs/migrations.md). See docs/authentication.md. Better Auth's tables (docs/better-auth.md), with our names.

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
