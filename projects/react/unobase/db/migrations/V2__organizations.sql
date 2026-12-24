alter table "ub"."session" add column "activeOrganizationId" text;

create table "ub"."organization" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "name" text not null,
    "slug" text not null unique,
    "logo" text,
    "createdAt" timestamptz not null,
    "metadata" text
);

create table "ub"."member" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "organizationId" uuid not null references "ub"."organization" ("id") on delete cascade,
    "userId" uuid not null references "ub"."user" ("id") on delete cascade,
    "role" text not null,
    "createdAt" timestamptz not null
);

create table "ub"."invitation" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "organizationId" uuid not null references "ub"."organization" ("id") on delete cascade,
    "email" text not null,
    "role" text,
    "status" text not null,
    "expiresAt" timestamptz not null,
    "createdAt" timestamptz default CURRENT_TIMESTAMP not null,
    "inviterId" uuid not null references "ub"."user" ("id") on delete cascade
);

create index "member_organizationId_idx" on "ub"."member" ("organizationId");

create index "member_userId_idx" on "ub"."member" ("userId");

create index "invitation_organizationId_idx" on "ub"."invitation" ("organizationId");

create index "invitation_email_idx" on "ub"."invitation" ("email");
