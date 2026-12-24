-- The login server (docs/auth/login-server.md): the company's apps that log in here, and the APIs their tokens are for.

-- Registers an app (or updates it: a seed can run again). From SQL only, like ub.grant_role: requests have no
-- rights on ub's tables. The app is a public client (a frontend, no secret) with PKCE that may log out here; its
-- tokens are JWTs made for `audience`, the API of its backend (auth.external.audience there): an absolute URI, such as the
-- API's URL.
--   SELECT ub.register_client('shop', 'Shop', ARRAY['https://shop.example.com/'],
--                                  ARRAY['https://shop.example.com/'], 'https://shop.example.com/api',
--                                  backchannel_logout_uri => 'https://shop.example.com/api/auth/backchannel-logout');
-- redirect_uris: exact URLs (the app's root, where the client finishes logins: its redirectUri option).
-- trusted: the company's own app, logging users in without asking them. false (an app of another company): users
-- are asked once, on the consent page, whether it may have their name and email address.
-- backchannel_logout_uri: where the app's backend hears at once that a user's session ended here (its
-- /api/auth/backchannel-logout); null: the app notices when its token expires (5 minutes at most, or access_token_seconds).
-- access_token_seconds: how long its access tokens last, 10 to 300 (the default, 5 minutes); null: unchanged, so back
-- to the default with 300. Its API's, the audience's: shared by the clients of one app. For an app without a
-- back-channel logout, which keeps a user's token until it expires: a shorter time, after a logout or access taken back.
-- app: the app whose roles its tokens carry; null: its own (client_id). Another client of an app, such as its admin page
-- with a client of its own (docs/features/admin.md): app => 'shop', registered first.
CREATE OR REPLACE FUNCTION ub.register_client(
    client_id text,
    name text,
    redirect_uris text[],
    post_logout_redirect_uris text[],
    audience text,
    trusted boolean DEFAULT true,
    backchannel_logout_uri text DEFAULT NULL,
    app text DEFAULT NULL,
    access_token_seconds integer DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF client_id IS NULL OR client_id !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' THEN
        RAISE EXCEPTION 'A client id is letters, digits, dots, dashes and underscores, got: %', client_id
            USING ERRCODE = '22023';
    END IF;
    IF coalesce(cardinality(redirect_uris), 0) = 0 THEN
        RAISE EXCEPTION 'The client % needs at least one redirect URI', client_id USING ERRCODE = '22023';
    END IF;
    -- RFC 8707: an absolute URI, such as the app's API URL.
    IF audience IS NULL OR audience !~ '^[A-Za-z][A-Za-z0-9+.-]*:[^#\s]+$' THEN
        RAISE EXCEPTION 'The client %''s audience (the API its tokens are for) must be an absolute URI, such as '
                        'https://shop.example.com/api, got: %', client_id, audience
            USING ERRCODE = '22023';
    END IF;

    -- Under the login server's own 5 minutes (LOGIN_SERVER_ACCESS_TOKEN_SECONDS): a token can't last longer.
    IF access_token_seconds IS NOT NULL AND access_token_seconds NOT BETWEEN 10 AND 300 THEN
        RAISE EXCEPTION 'The client %''s access_token_seconds is from 10 to 300, got: %', client_id, access_token_seconds
            USING ERRCODE = '22023';
    END IF;

    IF backchannel_logout_uri IS NOT NULL AND backchannel_logout_uri !~ '^https?://[^#\s]+$' THEN
        RAISE EXCEPTION 'The client %''s back-channel logout URI must be an http(s) URL, got: %',
            client_id, backchannel_logout_uri
            USING ERRCODE = '22023';
    END IF;

    IF app IS NOT NULL AND app <> client_id THEN
        PERFORM ub.assert_app(app);
    END IF;

    -- metadata.app: whose roles its tokens carry, the client id or its app (Better Auth gives the claims only the metadata).
    INSERT INTO ub."oauthClient" (
        "clientId", name, "redirectUris", "postLogoutRedirectUris", disabled, "skipConsent", "enableEndSession",
        "backchannelLogoutUri", "backchannelLogoutSessionRequired", "tokenEndpointAuthMethod", "applicationType",
        "grantTypes", "responseTypes", "requirePKCE", scopes, metadata, "createdAt", "updatedAt"
    ) VALUES (
        register_client.client_id, register_client.name, to_jsonb(redirect_uris),
        to_jsonb(coalesce(post_logout_redirect_uris, ARRAY[]::text[])), false, coalesce(trusted, true), true,
        register_client.backchannel_logout_uri, register_client.backchannel_logout_uri IS NOT NULL,
        'none', 'web', '["authorization_code", "refresh_token"]', '["code"]', true,
        '["openid", "profile", "email", "offline_access"]',
        jsonb_build_object('app', coalesce(register_client.app, register_client.client_id)), now(), now()
    )
    ON CONFLICT ("clientId") DO UPDATE SET
        name = excluded.name,
        "redirectUris" = excluded."redirectUris",
        "postLogoutRedirectUris" = excluded."postLogoutRedirectUris",
        "skipConsent" = excluded."skipConsent",
        "backchannelLogoutUri" = excluded."backchannelLogoutUri",
        "backchannelLogoutSessionRequired" = excluded."backchannelLogoutSessionRequired",
        metadata = excluded.metadata,
        disabled = false,
        "updatedAt" = now();

    INSERT INTO ub."oauthResource" (identifier, name, "createdAt", "updatedAt")
    VALUES (audience, audience, now(), now())
    ON CONFLICT (identifier) DO NOTHING;
    IF access_token_seconds IS NOT NULL THEN
        UPDATE ub."oauthResource" SET "accessTokenTtl" = access_token_seconds WHERE identifier = audience;
    END IF;

    DELETE FROM ub."oauthClientResource" r
    WHERE r."clientId" = register_client.client_id AND r."resourceId" <> audience;
    INSERT INTO ub."oauthClientResource" ("clientId", "resourceId", "createdAt")
    VALUES (register_client.client_id, audience, now())
    ON CONFLICT ("clientId", "resourceId") DO NOTHING;
END;
$$;

-- Turns an app off: it can't log users in anymore, and its refresh tokens stop working. Its access tokens end within
-- five minutes.
CREATE OR REPLACE FUNCTION ub.disable_client(client_id text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    UPDATE ub."oauthClient" c SET disabled = true, "updatedAt" = now() WHERE c."clientId" = disable_client.client_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No client %', client_id USING ERRCODE = 'P0002';
    END IF;
    UPDATE ub."oauthRefreshToken" t SET revoked = now()
    WHERE t."clientId" = disable_client.client_id AND t.revoked IS NULL;
END;
$$;
