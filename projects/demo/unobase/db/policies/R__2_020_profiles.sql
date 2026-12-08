-- Each user sees and changes only their own profile.
ALTER TABLE protected.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_profile ON protected.profiles;
CREATE POLICY own_profile ON protected.profiles
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
