-- Email verification and password reset (framework migration: never edited once released, see docs/migrations.md).
-- See docs/authentication.md.

-- When the user confirmed their address (opened the link of the verification email). Null: not yet.
ALTER TABLE ub_auth.users ADD COLUMN email_verified_at timestamptz;

-- One-time links sent by email. Like sessions, only the SHA-256 of the token is stored.
CREATE TABLE ub_auth.tokens (
    token_hash text        PRIMARY KEY,
    user_id    uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    purpose    text        NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
    -- The address the link was sent to: a verification only counts for that address.
    email      text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);

CREATE INDEX tokens_user_id_idx ON ub_auth.tokens (user_id, purpose);
