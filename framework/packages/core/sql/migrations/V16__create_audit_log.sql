CREATE TABLE ub.audit_log (
    id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at      timestamptz NOT NULL DEFAULT now(),
    table_name      text        NOT NULL,
    row_key         jsonb       NOT NULL,
    new_row_key     jsonb,
    change          text        NOT NULL,
    old_values      jsonb,
    new_values      jsonb,
    user_id         uuid,
    impersonated_by uuid
);

CREATE INDEX audit_log_row_key_idx ON ub.audit_log USING gin (row_key jsonb_path_ops);
CREATE INDEX audit_log_new_row_key_idx ON ub.audit_log USING gin (new_row_key jsonb_path_ops) WHERE new_row_key IS NOT NULL;
CREATE INDEX audit_log_created_at_idx ON ub.audit_log (created_at);
CREATE INDEX audit_log_user_id_idx ON ub.audit_log (user_id, id);
