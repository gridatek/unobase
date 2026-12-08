-- Each user sees and changes only their own profile.
ALTER TABLE private.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_profile ON private.profiles;
CREATE POLICY own_profile ON private.profiles
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
