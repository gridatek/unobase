CREATE SCHEMA IF NOT EXISTS ub;
CREATE SCHEMA IF NOT EXISTS fn;

create table "ub"."user" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "name" text not null,
    "email" text not null unique,
    "emailVerified" boolean not null,
    "image" text,
    "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
    "updatedAt" timestamptz default CURRENT_TIMESTAMP not null,
    "role" text,
    "banned" boolean,
    "banReason" text,
    "banExpires" timestamptz,
    "twoFactorEnabled" boolean
);

create table "ub"."session" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "expiresAt" timestamptz not null,
    "token" text not null unique,
    "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
    "updatedAt" timestamptz not null,
    "ipAddress" text,
    "userAgent" text,
    "userId" uuid not null references "ub"."user" ("id") on delete cascade,
    "impersonatedBy" text,
    "twoFactor" boolean
);

create table "ub"."account" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "accountId" text not null,
    "providerId" text not null,
    "userId" uuid not null references "ub"."user" ("id") on delete cascade,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamptz,
    "refreshTokenExpiresAt" timestamptz,
    "scope" text,
    "password" text,
    "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
    "updatedAt" timestamptz not null
);

create table "ub"."verification" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "identifier" text not null,
    "value" text not null,
    "expiresAt" timestamptz not null,
    "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
    "updatedAt" timestamptz default CURRENT_TIMESTAMP not null
);

create table "ub"."passkey" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "name" text,
    "publicKey" text not null,
    "userId" uuid not null references "ub"."user" ("id") on delete cascade,
    "credentialID" text not null,
    "counter" integer not null,
    "deviceType" text not null,
    "backedUp" boolean not null,
    "transports" text,
    "createdAt" timestamptz,
    "aaguid" text
);

create table "ub"."twoFactor" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "secret" text not null,
    "backupCodes" text not null,
    "userId" uuid not null references "ub"."user" ("id") on delete cascade,
    "verified" boolean,
    "failedVerificationCount" integer,
    "lockedUntil" timestamptz
);

create table "ub"."rateLimit" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "key" text not null unique,
    "count" integer not null,
    "lastRequest" bigint not null
);

create index "session_userId_idx" on "ub"."session" ("userId");

create index "account_userId_idx" on "ub"."account" ("userId");

create index "verification_identifier_idx" on "ub"."verification" ("identifier");

create index "passkey_userId_idx" on "ub"."passkey" ("userId");

create index "passkey_credentialID_idx" on "ub"."passkey" ("credentialID");

create index "twoFactor_secret_idx" on "ub"."twoFactor" ("secret");

create index "twoFactor_userId_idx" on "ub"."twoFactor" ("userId");
