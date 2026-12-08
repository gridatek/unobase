-- Descriptions, shown in the API documentation (GET /openapi.json in dev mode, docs/openapi.md).

COMMENT ON TABLE protected.projects IS 'A project, owned by one user.';
COMMENT ON COLUMN protected.projects.owner_id IS 'The user who created the project.';
COMMENT ON COLUMN protected.projects.name IS 'From 1 to 200 characters.';
