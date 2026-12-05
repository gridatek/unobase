-- Local only (UB_ENV=local): an admin account to try the admin role (docs/authentication.md, "Roles"), used by the
-- E2E tests. Log in as admin@demo.localhost with the password correct-horse-battery. Never in staging or production.
INSERT INTO ub_auth.users (email, password_hash, email_verified_at)
VALUES ('admin@demo.localhost', '{bcrypt}$2a$10$v.xv5b9YhKH4zWJK2jESP.9sHnvmd1kRLuUii9hkrkXZbd8y3OF8G', now())
ON CONFLICT (email) DO NOTHING;

SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = 'admin@demo.localhost';
