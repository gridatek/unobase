-- A call sent again with its Idempotency-Key does its work once (docs/get-started/backend.md, "A call sent twice"). The
-- backend calls these two in the call's own transaction, as its user: the key and the answer are kept with the call's
-- changes, or not at all.
--
-- SECURITY DEFINER: requests can't read or write ub.call_answers themselves, and here only their own user's.

-- Takes a key for a call. is_new: it runs. Else its answer, kept by the first one; `same` is false when that one was
-- another call. While the first one runs, waits for its end.
CREATE OR REPLACE FUNCTION ub.take_call_key(key text, call text, OUT is_new boolean, OUT same boolean, OUT answer text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
BEGIN
    -- A few at each call, so that they never pile up.
    DELETE FROM ub.call_answers WHERE (user_id, key) IN (
        SELECT user_id, key FROM ub.call_answers WHERE created_at < now() - interval '1 day'
        ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED);
    LOOP
        -- This key can be expired even when a hundred older answers filled the cleanup batch.
        INSERT INTO ub.call_answers AS old (user_id, key, call) VALUES (ub.user_id(), take_call_key.key, take_call_key.call)
        ON CONFLICT (user_id, key) DO UPDATE
            SET call = EXCLUDED.call, answer = NULL, created_at = now()
            WHERE old.created_at < now() - interval '1 day';
        is_new := FOUND;
        EXIT WHEN is_new;
        SELECT kept.call = take_call_key.call, kept.answer INTO same, answer
        FROM ub.call_answers kept WHERE kept.user_id = ub.user_id() AND kept.key = take_call_key.key;
        -- Not found: deleted in between, its day over.
        EXIT WHEN FOUND;
    END LOOP;
END
$$;

-- The answer of a call that took this key.
CREATE OR REPLACE FUNCTION ub.keep_call_answer(key text, answer text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    UPDATE ub.call_answers kept SET answer = keep_call_answer.answer
    WHERE kept.user_id = ub.user_id() AND kept.key = keep_call_answer.key
$$;
