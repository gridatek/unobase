-- Each user sees and writes only their own wishes.

ALTER TABLE protected.wishes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_wishes ON protected.wishes;

CREATE POLICY own_wishes ON protected.wishes
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
