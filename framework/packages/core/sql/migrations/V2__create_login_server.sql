create table "ub"."jwks" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "publicKey" text not null,
    "privateKey" text not null,
    "createdAt" timestamptz not null,
    "expiresAt" timestamptz,
    "alg" text,
    "crv" text
);

create table "ub"."oauthClient" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "clientId" text not null unique,
    "clientSecret" text,
    "clientDiscoveryId" text,
    "disabled" boolean,
    "skipConsent" boolean,
    "enableEndSession" boolean,
    "subjectType" text,
    "scopes" jsonb,
    "clientCredentialsScopes" jsonb,
    "userId" uuid references "ub"."user" ("id") on delete cascade,
    "createdAt" timestamptz,
    "updatedAt" timestamptz,
    "name" text,
    "uri" text,
    "icon" text,
    "contacts" jsonb,
    "tos" text,
    "policy" text,
    "softwareId" text,
    "softwareVersion" text,
    "softwareStatement" text,
    "redirectUris" jsonb not null,
    "postLogoutRedirectUris" jsonb,
    "backchannelLogoutUri" text,
    "backchannelLogoutSessionRequired" boolean,
    "tokenEndpointAuthMethod" text,
    "applicationType" text,
    "jwks" text,
    "jwksUri" text,
    "grantTypes" jsonb,
    "responseTypes" jsonb,
    "requirePKCE" boolean,
    "dpopBoundAccessTokens" boolean,
    "referenceId" text,
    "metadata" jsonb
);

create table "ub"."oauthResource" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "identifier" text not null unique,
    "name" text not null,
    "accessTokenTtl" integer,
    "refreshTokenTtl" integer,
    "signingAlgorithm" text,
    "signingKeyId" text,
    "allowedScopes" jsonb,
    "customClaims" jsonb,
    "dpopBoundAccessTokensRequired" boolean,
    "disabled" boolean,
    "createdAt" timestamptz,
    "updatedAt" timestamptz,
    "policyVersion" integer,
    "metadata" jsonb
);

create table "ub"."oauthClientResource" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "clientId" text not null references "ub"."oauthClient" ("clientId") on delete cascade,
    "resourceId" text not null references "ub"."oauthResource" ("identifier") on delete cascade,
    "metadata" jsonb,
    "createdAt" timestamptz
);

create table "ub"."oauthRefreshToken" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "token" text not null unique,
    "clientId" text not null references "ub"."oauthClient" ("clientId") on delete cascade,
    "sessionId" uuid references "ub"."session" ("id") on delete set null,
    "userId" uuid not null references "ub"."user" ("id") on delete cascade,
    "referenceId" text,
    "authorizationCodeId" text,
    "resources" jsonb,
    "requestedUserInfoClaims" jsonb,
    "expiresAt" timestamptz not null,
    "createdAt" timestamptz not null,
    "revoked" timestamptz,
    "rotatedAt" timestamptz,
    "rotationReplayResponse" text,
    "rotationReplayExpiresAt" timestamptz,
    "authTime" timestamptz,
    "confirmation" jsonb,
    "scopes" jsonb not null
);

create table "ub"."oauthAccessToken" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "token" text not null unique,
    "clientId" text not null references "ub"."oauthClient" ("clientId") on delete cascade,
    "sessionId" uuid references "ub"."session" ("id") on delete set null,
    "userId" uuid references "ub"."user" ("id") on delete cascade,
    "referenceId" text,
    "authorizationCodeId" text,
    "resources" jsonb,
    "requestedUserInfoClaims" jsonb,
    "refreshId" uuid references "ub"."oauthRefreshToken" ("id") on delete cascade,
    "expiresAt" timestamptz not null,
    "createdAt" timestamptz not null,
    "revoked" timestamptz,
    "confirmation" jsonb,
    "scopes" jsonb not null
);

create table "ub"."oauthConsent" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "clientId" text not null references "ub"."oauthClient" ("clientId") on delete cascade,
    "userId" uuid references "ub"."user" ("id") on delete cascade,
    "referenceId" text,
    "resources" jsonb,
    "requestedUserInfoClaims" jsonb,
    "scopes" jsonb not null,
    "createdAt" timestamptz not null,
    "updatedAt" timestamptz not null
);

create table "ub"."oauthClientAssertion" (
    "id" uuid default pg_catalog.gen_random_uuid() not null primary key,
    "expiresAt" timestamptz not null
);

create index "oauthClient_userId_idx" on "ub"."oauthClient" ("userId");

create index "oauthClientResource_clientId_idx" on "ub"."oauthClientResource" ("clientId");

create index "oauthClientResource_resourceId_idx" on "ub"."oauthClientResource" ("resourceId");

create index "oauthRefreshToken_clientId_idx" on "ub"."oauthRefreshToken" ("clientId");

create index "oauthRefreshToken_sessionId_idx" on "ub"."oauthRefreshToken" ("sessionId");

create index "oauthRefreshToken_userId_idx" on "ub"."oauthRefreshToken" ("userId");

create index "oauthRefreshToken_authorizationCodeId_idx" on "ub"."oauthRefreshToken" ("authorizationCodeId");

create index "oauthAccessToken_clientId_idx" on "ub"."oauthAccessToken" ("clientId");

create index "oauthAccessToken_sessionId_idx" on "ub"."oauthAccessToken" ("sessionId");

create index "oauthAccessToken_userId_idx" on "ub"."oauthAccessToken" ("userId");

create index "oauthAccessToken_authorizationCodeId_idx" on "ub"."oauthAccessToken" ("authorizationCodeId");

create index "oauthAccessToken_refreshId_idx" on "ub"."oauthAccessToken" ("refreshId");

create index "oauthConsent_clientId_idx" on "ub"."oauthConsent" ("clientId");

create index "oauthConsent_userId_idx" on "ub"."oauthConsent" ("userId");

create unique index "oauthClientResource_clientId_resourceId_uidx" on "ub"."oauthClientResource" ("clientId", "resourceId");
