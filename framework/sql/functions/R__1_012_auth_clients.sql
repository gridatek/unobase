-- The login server (docs/login-server.md): the company's apps that log in here, and the APIs their tokens are for.

-- Registers an app (or updates it: a seed can run again). From SQL only, like ub_auth.grant_role: request roles have no
-- rights on ub_auth's tables. The app is a public client (a frontend, no secret) with PKCE, trusted (no consent page),
-- that may log out here; its tokens are JWTs made for `audience`, the API of its backend (UB_AUTH_AUDIENCE there): an
-- absolute URI, such as the API's URL.
--   SELECT ub_auth.register_client('shop', 'Shop', ARRAY['https://shop.example.com/'],
--                                  ARRAY['https://shop.example.com/'], 'https://shop.example.com/api');
-- redirect_uris: exact URLs (the app's root, where the client finishes logins: its redirectUri option).
CREATE OR REPLACE FUNCTION ub_auth.register_client(
    client_id text,
    name text,
    redirect_uris text[],
    post_logout_redirect_uris text[],
    audience text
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

    INSERT INTO ub_auth.oauth_clients AS c (
        client_id, name, redirect_uris, post_logout_redirect_uris, disabled, skip_consent, enable_end_session,
        token_endpoint_auth_method, application_type, grant_types, response_types, require_pkce, scopes
    ) VALUES (
        register_client.client_id, register_client.name, to_jsonb(redirect_uris),
        to_jsonb(coalesce(post_logout_redirect_uris, ARRAY[]::text[])), false, true, true,
        'none', 'web', '["authorization_code", "refresh_token"]', '["code"]', true,
        '["openid", "profile", "email", "offline_access"]'
    )
    ON CONFLICT ON CONSTRAINT oauth_clients_client_id_key DO UPDATE SET
        name = excluded.name,
        redirect_uris = excluded.redirect_uris,
        post_logout_redirect_uris = excluded.post_logout_redirect_uris,
        disabled = false,
        updated_at = now();

    INSERT INTO ub_auth.oauth_resources (identifier, name)
    VALUES (audience, audience)
    ON CONFLICT (identifier) DO NOTHING;

    DELETE FROM ub_auth.oauth_client_resources r
    WHERE r.client_id = register_client.client_id AND r.resource_id <> audience;
    INSERT INTO ub_auth.oauth_client_resources (client_id, resource_id)
    VALUES (register_client.client_id, audience)
    ON CONFLICT ON CONSTRAINT oauth_client_resources_client_id_resource_id_key DO NOTHING;
END;
$$;

-- Turns an app off: it can't log users in anymore, and its refresh tokens stop working. Its access tokens end within
-- five minutes.
CREATE OR REPLACE FUNCTION ub_auth.disable_client(client_id text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    UPDATE ub_auth.oauth_clients c SET disabled = true, updated_at = now() WHERE c.client_id = disable_client.client_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No client %', client_id USING ERRCODE = 'P0002';
    END IF;
    UPDATE ub_auth.oauth_refresh_tokens t SET revoked = now()
    WHERE t.client_id = disable_client.client_id AND t.revoked IS NULL;
END;
$$;
