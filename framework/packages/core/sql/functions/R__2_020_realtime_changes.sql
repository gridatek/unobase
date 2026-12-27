-- The changes of a table, sent to channels (docs/features/realtime.md, "Following a table"), without a trigger to write.
-- In a migration, one line for each channel a row belongs to:
--   SELECT ub.publish_changes('public.moves', 'room:{room_id}', columns => ARRAY['id', 'player_id', 'x', 'y']);
-- Everyone in the channel sees these columns, whatever the table's policies.

-- Some columns of a row, given as JSON. Null for no row.
CREATE OR REPLACE FUNCTION ub.pick(changed jsonb, columns text[], table_name regclass)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
    name text;
    picked jsonb := '{}';
BEGIN
    IF changed IS NULL THEN
        RETURN NULL;
    END IF;
    FOREACH name IN ARRAY columns LOOP
        IF changed -> name IS NULL THEN
            RAISE EXCEPTION '% has no column "%" anymore: call ub.publish_changes again with its columns now', table_name, name
                USING ERRCODE = '42703';
        END IF;
        picked := picked || jsonb_build_object(name, changed -> name);
    END LOOP;
    RETURN picked;
END
$$;

-- The channel of a row: 'room:42' for 'room:{room_id}'. Null, so nothing to send, when no app can be in it: the column is
-- empty, or can't be a part of a channel's name.
CREATE OR REPLACE FUNCTION ub.row_channel(channel text, changed jsonb, table_name regclass)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
    name text;
    part text;
BEGIN
    IF changed IS NULL THEN
        RETURN NULL;
    END IF;
    FOR name IN SELECT m[1] FROM regexp_matches(channel, '\{([^{}]+)\}', 'g') AS m LOOP
        part := ub.pick(changed, ARRAY[name], table_name) ->> name;
        IF part IS NULL OR part LIKE '%:%' THEN
            RETURN NULL;
        END IF;
        channel := replace(channel, '{' || name || '}', part);
    END LOOP;
    RETURN CASE WHEN ub.is_channel(channel) THEN channel END;
END
$$;

-- The trigger of ub.publish_changes: the channel, the event, the columns to send, the primary key.
CREATE OR REPLACE FUNCTION ub.publish_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    columns text[] := TG_ARGV[2];
    key text[] := TG_ARGV[3];
    -- What the row was, and what it is: null for a new one, and for a deleted one.
    was jsonb := to_jsonb(OLD);
    is_now jsonb := to_jsonb(NEW);
    left_channel text := ub.row_channel(TG_ARGV[0], was, TG_RELID);
    channel text := ub.row_channel(TG_ARGV[0], is_now, TG_RELID);
BEGIN
    IF left_channel = channel AND ub.pick(was, key, TG_RELID) = ub.pick(is_now, key, TG_RELID) THEN
        -- Only when something they see has changed; with the key alone, the app reads the rest: any change counts.
        IF was <> is_now AND (columns <@ key OR ub.pick(was, columns, TG_RELID) <> ub.pick(is_now, columns, TG_RELID)) THEN
            PERFORM ub.publish_row(channel, TG_ARGV[1], 'update', is_now, columns, key, TG_RELID);
        END IF;
        RETURN NULL;
    END IF;
    -- Another channel, or another key: gone from one, new in the other.
    PERFORM ub.publish_row(left_channel, TG_ARGV[1], 'delete', was, columns, key, TG_RELID);
    PERFORM ub.publish_row(channel, TG_ARGV[1], 'insert', is_now, columns, key, TG_RELID);
    RETURN NULL;
END
$$;

-- Saved with the change, like any ub.publish. No write is refused: of a row too big for a message, only its key is sent, if
-- the project chose to send it, and nothing if that is too big too.
CREATE OR REPLACE FUNCTION ub.publish_row(channel text, event text, change text, changed jsonb, columns text[], key text[], table_name regclass)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    payload jsonb;
BEGIN
    IF channel IS NULL THEN
        RETURN;
    END IF;
    payload := jsonb_build_object('change', change, 'row', ub.pick(changed, columns, table_name));
    IF octet_length(CAST(payload AS text)) > 4096 THEN
        key := ARRAY(SELECT name FROM unnest(key) AS name WHERE name = ANY (columns));
        payload := jsonb_build_object('change', change, 'row', ub.pick(changed, key, table_name), 'partial', true);
    END IF;
    IF octet_length(CAST(payload AS text)) > 4096 THEN
        payload := jsonb_build_object('change', change, 'row', CAST('{}' AS jsonb), 'partial', true);
    END IF;
    PERFORM ub.publish(channel, event, payload);
END
$$;

-- `{column}` in the channel is the row's. Without columns, the primary key is sent. The event is the table's name. Again
-- with the same channel: its columns are replaced. Not anymore: DROP TRIGGER "publish_changes room:{room_id}" ON public.moves.
CREATE OR REPLACE FUNCTION ub.publish_changes(table_name regclass, channel text, columns text[] DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    event text := (SELECT c.relname FROM pg_class c WHERE c.oid = table_name);
    key text[] := ARRAY(
        SELECT CAST(a.attname AS text) FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
        WHERE i.indrelid = table_name AND i.indisprimary ORDER BY a.attnum);
    sent text[] := coalesce(columns, key);
    unknown text;
BEGIN
    IF ub.is_channel(regexp_replace(channel, '\{[^{}]+\}', 'x', 'g')) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid realtime channel: %', channel USING ERRCODE = '22023';
    END IF;
    PERFORM ub.check_message('table', event, '{}');
    -- The trigger's name says the channel, and PostgreSQL would cut it.
    IF octet_length(channel) > 47 THEN
        RAISE EXCEPTION 'The channel % is too long: at most 47 characters', channel USING ERRCODE = '22023';
    END IF;
    IF sent = '{}' THEN
        RAISE EXCEPTION '% has no primary key: name the columns to send', table_name USING ERRCODE = '22023';
    END IF;
    SELECT name INTO unknown
    FROM unnest(sent || ARRAY(SELECT m[1] FROM regexp_matches(channel, '\{([^{}]+)\}', 'g') AS m)) AS name
    WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attrelid = table_name AND a.attname = name AND a.attnum > 0 AND NOT a.attisdropped);
    IF FOUND THEN
        RAISE EXCEPTION '% has no column "%"', table_name, unknown USING ERRCODE = '42703';
    END IF;
    EXECUTE format(
        'CREATE OR REPLACE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION ub.publish_change(%L, %L, %L, %L)',
        'publish_changes ' || channel, table_name, channel, event, sent, key);
END
$$;
