CREATE SCHEMA IF NOT EXISTS ub;
CREATE SCHEMA IF NOT EXISTS fn;

create table "ub"."users" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "name" text not null,
    "email" text not null unique,
    "email_verified" boolean not null,
    "image" text,
    "created_at" timestamptz default CURRENT_TIMESTAMP not null,
    "updated_at" timestamptz default CURRENT_TIMESTAMP not null,
    "role" text,
    "banned" boolean,
    "ban_reason" text,
    "ban_expires" timestamptz,
    "two_factor_enabled" boolean
);

create table "ub"."sessions" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "expires_at" timestamptz not null,
    "token" text not null unique,
    "created_at" timestamptz default CURRENT_TIMESTAMP not null,
    "updated_at" timestamptz not null,
    "ip_address" text,
    "user_agent" text,
    "user_id" uuid not null references "ub"."users" ("id") on delete cascade,
    "impersonated_by" text,
    "two_factor" boolean
);

create table "ub"."accounts" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "account_id" text not null,
    "provider_id" text not null,
    "user_id" uuid not null references "ub"."users" ("id") on delete cascade,
    "access_token" text,
    "refresh_token" text,
    "id_token" text,
    "access_token_expires_at" timestamptz,
    "refresh_token_expires_at" timestamptz,
    "scope" text,
    "password" text,
    "created_at" timestamptz default CURRENT_TIMESTAMP not null,
    "updated_at" timestamptz not null
);

create table "ub"."verifications" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "identifier" text not null,
    "value" text not null,
    "expires_at" timestamptz not null,
    "created_at" timestamptz default CURRENT_TIMESTAMP not null,
    "updated_at" timestamptz default CURRENT_TIMESTAMP not null
);

create table "ub"."passkeys" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "name" text,
    "public_key" text not null,
    "user_id" uuid not null references "ub"."users" ("id") on delete cascade,
    "credential_id" text not null,
    "counter" integer not null,
    "device_type" text not null,
    "backed_up" boolean not null,
    "transports" text,
    "created_at" timestamptz,
    "aaguid" text
);

create table "ub"."two_factors" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "secret" text not null,
    "backup_codes" text not null,
    "user_id" uuid not null references "ub"."users" ("id") on delete cascade,
    "verified" boolean,
    "failed_verification_count" integer,
    "locked_until" timestamptz
);

create table "ub"."rate_limits" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "key" text not null unique,
    "count" integer not null,
    "last_request" bigint not null
);

create index "sessions_user_id_idx" on "ub"."sessions" ("user_id");

create index "accounts_user_id_idx" on "ub"."accounts" ("user_id");

create unique index "accounts_provider_id_account_id_uidx" on "ub"."accounts" ("provider_id", "account_id");

create index "verifications_identifier_idx" on "ub"."verifications" ("identifier");

create index "passkeys_user_id_idx" on "ub"."passkeys" ("user_id");

create index "passkeys_credential_id_idx" on "ub"."passkeys" ("credential_id");

create index "two_factors_secret_idx" on "ub"."two_factors" ("secret");

create index "two_factors_user_id_idx" on "ub"."two_factors" ("user_id");
