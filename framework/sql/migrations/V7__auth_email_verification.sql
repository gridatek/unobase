-- Email verification, password reset and rate limits (framework migration: never edited once released, see
-- docs/migrations.md). See docs/authentication.md. Better Auth's tables (docs/better-auth.md), with our names.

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
