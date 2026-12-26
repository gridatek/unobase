-- The exposed SQL functions as OpenAPI 3.2 (docs/database/openapi.md), for GET /api/openapi.json in dev mode.
--
-- Three parameters. $1: a JSON object of the exposed functions, each with the methods it answers, its main one first,
-- whether visitors may call it without a login, and its own limit for its body, if any
-- ({"read_tags": {"methods": ["get", "post"], "public": false, "maxBodySizeKb": 2048}}): the
-- backend's function registry decides; this query only describes them. Each method
-- is an operation (GET with its arguments in the query string), the main one with the function's name as operationId,
-- the others <name>.<method>, which no function's name can be; QUERY too (OpenAPI 3.2), with its arguments in the body.
-- $2: true for unobase types (docs/database/types.md): every table, view, composite type and enum
-- of the project's schemas is described too, used by a function or not.
-- $3: a JSON array of the types described besides, by name (["public.projects"]): those the project's own spec refers to.
-- Returns one row, one column, as text: {"paths": {"/api/rpc/<name>": ...}, "schemas": {"<schema>.<type>": ...}}.
--
-- Types (PostgreSQL to JSON Schema, as the backends send them with to_jsonb):
--   text, varchar, char, name -> string; uuid -> string uuid; timestamp(tz) -> string date-time; date -> string date;
--   smallint, integer -> integer, bigint -> integer int64; real, double precision, numeric -> number (decimal: $2);
--   boolean -> boolean; with $2, timestamp -> string local-date-time, time -> string time, interval -> string duration;
--   json, jsonb -> any; T[] -> array of T; domain -> its base type;
--   an argument whose default is NULL -> its type or null;
--   table, composite type or enum -> a $ref to its schema under components.schemas; anything else -> string.
-- RETURNS TABLE (…) of several columns: an object of those columns, inline (each may be null: a function's columns
-- can't be declared NOT NULL). Of one column: its values, as SETOF that type.
--
-- Hints in comments (docs/database/openapi.md, "Hints"), each on a line of its own, removed from the descriptions:
--   @not-null [a, b]  on a composite type (or table): every field, or those, is never null. On a function: its
--                     RETURNS TABLE columns.
--   @nullable         on a function that returns one row or one value: it may be null (x-nullable, for the types: the
--                     schema says it of every function).
--   @schema {…}       on a json/jsonb column (of a table or a composite type): the JSON Schema of its values. On a
--                     function: of its json/jsonb result.
--   @schema col {…}   on a function: of its RETURNS TABLE column col.
--   @method get, …    on a function: the methods it answers (the rpc feature reads it; $1 gives them).
--   @public           on a function: visitors may call it, without a login (the same: $1 says so).
--   @max-body-size-kb on a function: the largest body it takes (the same: $1 says so).
-- A @schema that isn't JSON becomes {} with a description saying so.
WITH RECURSIVE
  fn AS (
    SELECT p.oid,
           p.proname                                       AS name,
           p.proretset                                     AS returns_set,
           p.prorettype                                    AS ret,
           -- Input arguments only: with RETURNS TABLE or OUT arguments, proargnames names every argument, in the
           -- order of proallargtypes and proargmodes.
           CASE WHEN p.proargmodes IS NULL THEN coalesce(p.proargnames, CAST(ARRAY[] AS text[]))
                ELSE ARRAY(SELECT m.name
                           FROM unnest(p.proargnames, CAST(p.proargmodes AS text[])) WITH ORDINALITY AS m(name, mode, pos)
                           WHERE m.mode = 'i' ORDER BY m.pos)
           END                                             AS arg_names,
           CAST(p.proargtypes AS oid[])                    AS arg_types,
           -- The columns of RETURNS TABLE (…), in order; empty otherwise.
           CASE WHEN p.proargmodes IS NULL THEN CAST(ARRAY[] AS text[])
                ELSE ARRAY(SELECT m.name
                           FROM unnest(p.proargnames, CAST(p.proargmodes AS text[])) WITH ORDINALITY AS m(name, mode, pos)
                           WHERE m.mode = 't' ORDER BY m.pos)
           END                                             AS out_names,
           CASE WHEN p.proargmodes IS NULL THEN CAST(ARRAY[] AS oid[])
                ELSE ARRAY(SELECT m.type_oid
                           FROM unnest(CAST(p.proallargtypes AS oid[]), CAST(p.proargmodes AS text[]))
                                WITH ORDINALITY AS m(type_oid, mode, pos)
                           WHERE m.mode = 't' ORDER BY m.pos)
           END                                             AS out_types,
           p.pronargs                                      AS arg_count,
           p.pronargdefaults                               AS default_count,
           obj_description(p.oid, 'pg_proc')               AS raw_comment
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'fn'
      AND p.prokind = 'f'
      AND p.proname IN (SELECT jsonb_object_keys(CAST(CAST($1 AS text) AS jsonb)))
  ),
  -- Every type the document needs: arguments, results, and what they contain (array elements, domain base types,
  -- composite columns), recursively.
  needed (type_oid) AS (
    SELECT ret FROM fn
    UNION
    -- $2, unobase types (docs/database/types.md): every table, view, composite type and enum of the project's schemas
    -- too, used by a function or not; not the framework's (ub), PostgreSQL's, an extension's, nor Flyway's history.
    SELECT t.oid
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    LEFT JOIN pg_class c ON c.oid = t.typrelid
    WHERE CAST($2 AS boolean)
      AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' AND n.nspname <> 'ub'
      AND (t.typtype = 'e' OR (t.typtype = 'c' AND c.relkind IN ('r', 'p', 'v', 'm', 'c') AND NOT c.relispartition))
      AND t.typname <> 'flyway_schema_history'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid IN (t.oid, c.oid) AND d.deptype = 'e')
    UNION
    SELECT t.oid
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typtype IN ('c', 'e')
      AND n.nspname || '.' || t.typname IN (SELECT jsonb_array_elements_text(CAST(CAST($3 AS text) AS jsonb)))
    UNION
    SELECT unnest(arg_types) FROM fn
    UNION
    SELECT unnest(out_types) FROM fn
    UNION
    SELECT x.type_oid
    FROM needed nd
    JOIN pg_type t ON t.oid = nd.type_oid
    CROSS JOIN LATERAL (
      SELECT t.typelem AS type_oid WHERE t.typcategory = 'A' AND t.typelem <> 0
      UNION ALL
      SELECT t.typbasetype WHERE t.typtype = 'd'
      UNION ALL
      SELECT a.atttypid
      FROM pg_attribute a
      WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
    ) x
  ),
  -- The schema of a type that is not an array or a domain.
  base AS (
    SELECT t.oid AS type_oid,
           CASE
             -- An enum, like a table or composite type: a shared schema (below), named, its values once.
             WHEN t.typtype IN ('c', 'e') THEN jsonb_build_object('$ref', '#/components/schemas/' || n.nspname || '.' || t.typname)
             -- bigint carries its format (OpenAPI's int64); numeric only for unobase types ($2): decimal is no format a
             -- validator knows (Ajv's strict mode refuses it). The backend's driver (postgres.js) gives both as text.
             WHEN t.typname IN ('int2', 'int4') THEN jsonb_build_object('type', 'integer')
             WHEN t.typname = 'int8' THEN jsonb_build_object('type', 'integer', 'format', 'int64')
             WHEN t.typname IN ('float4', 'float8') THEN jsonb_build_object('type', 'number')
             WHEN t.typname = 'numeric' AND CAST($2 AS boolean) THEN jsonb_build_object('type', 'number', 'format', 'decimal')
             WHEN t.typname = 'numeric' THEN jsonb_build_object('type', 'number')
             WHEN t.typname = 'bool' THEN jsonb_build_object('type', 'boolean')
             WHEN t.typname IN ('json', 'jsonb') THEN CAST('{}' AS jsonb)
             WHEN t.typname = 'uuid' THEN jsonb_build_object('type', 'string', 'format', 'uuid')
             -- unobase types ($2) tells each date and time type apart, for its Temporal type (docs/database/types.md):
             -- timestamp local-date-time, time and interval duration, formats the public document doesn't give.
             WHEN t.typname = 'timestamp' AND CAST($2 AS boolean) THEN jsonb_build_object('type', 'string', 'format', 'local-date-time')
             WHEN t.typname = 'time' AND CAST($2 AS boolean) THEN jsonb_build_object('type', 'string', 'format', 'time')
             WHEN t.typname = 'interval' AND CAST($2 AS boolean) THEN jsonb_build_object('type', 'string', 'format', 'duration')
             WHEN t.typname IN ('timestamptz', 'timestamp') THEN jsonb_build_object('type', 'string', 'format', 'date-time')
             WHEN t.typname = 'date' THEN jsonb_build_object('type', 'string', 'format', 'date')
             ELSE jsonb_build_object('type', 'string')
           END AS schema
    FROM needed nd
    JOIN pg_type t ON t.oid = nd.type_oid
    JOIN pg_namespace n ON n.oid = t.typnamespace
  ),
  -- A domain stands for its base type, through the domains it is made of.
  resolved AS (
    SELECT nd.type_oid, CAST(pg_basetype(nd.type_oid) AS oid) AS target
    FROM needed nd
  ),
  -- The schema of every needed type.
  schema_of AS (
    SELECT r.type_oid,
           CASE
             WHEN tt.typcategory = 'A' THEN jsonb_build_object(
               'type', 'array',
               'items', coalesce(
                 (SELECT b.schema FROM resolved re JOIN base b ON b.type_oid = re.target WHERE re.type_oid = tt.typelem),
                 jsonb_build_object('type', 'string')))
             ELSE coalesce(b.schema, jsonb_build_object('type', 'string'))
           END AS schema
    FROM resolved r
    JOIN pg_type tt ON tt.oid = r.target
    LEFT JOIN base b ON b.type_oid = r.target
  ),
  -- The hints of a comment (see above): its text without them, the fields never null ({*}: all), a @schema.
  hints AS (
    SELECT c.comment,
           nullif(btrim(regexp_replace(c.text, '(^|\n)@(not-null|nullable|schema|method|public|max-body-size-kb)([ \t][^\n]*)?(?=\n|$)', '', 'g'), E' \t\n'),
                  '') AS description,
           CASE
             WHEN nn IS NULL THEN CAST(ARRAY[] AS text[])
             WHEN coalesce(btrim(nn[2]), '') = '' THEN ARRAY['*']
             ELSE string_to_array(regexp_replace(nn[2], '\s', '', 'g'), ',')
           END AS not_null,
           c.text ~ '(^|\n)@nullable[ \t]*(\n|$)' AS nullable,
           CASE
             WHEN sc IS NULL THEN NULL
             WHEN pg_input_is_valid(sc[2], 'jsonb') THEN CAST(sc[2] AS jsonb)
             ELSE jsonb_build_object('description', 'Not JSON: the @schema in this comment')
           END AS schema,
           -- @schema col {…}: {"col": {…}, …}
           (SELECT jsonb_object_agg(m[2],
                     CASE WHEN pg_input_is_valid(m[3], 'jsonb') THEN CAST(m[3] AS jsonb)
                          ELSE jsonb_build_object('description', 'Not JSON: the @schema in this comment')
                     END)
            FROM regexp_matches(c.text, '(^|\n)@schema[ \t]+([a-z_][a-z0-9_]*)[ \t]+(\{[^\n]*)', 'g') AS m
           ) AS column_schemas
    FROM (
      SELECT k.comment, replace(k.comment, E'\r\n', E'\n') AS text
      FROM (
        SELECT raw_comment AS comment FROM fn
        UNION
        SELECT coalesce(obj_description(t.typrelid, 'pg_class'), obj_description(t.oid, 'pg_type'))
        FROM pg_type t WHERE t.typtype = 'c' AND t.oid IN (SELECT type_oid FROM needed)
        UNION
        SELECT col_description(a.attrelid, a.attnum)
        FROM pg_type t
        JOIN pg_attribute a ON a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE t.typtype = 'c' AND t.oid IN (SELECT type_oid FROM needed)
      ) k
      WHERE k.comment IS NOT NULL
    ) c
    CROSS JOIN LATERAL regexp_match(c.text, '(^|\n)@not-null([ \t][^\n]*)?(\n|$)') AS nn
    CROSS JOIN LATERAL regexp_match(c.text, '(^|\n)@schema[ \t]+(\{[^\n]*)') AS sc
  ),
  -- Tables and composite types: shared schemas. Every column is present in the JSON (null when NULL), so all are
  -- required; columns without NOT NULL (or @not-null on the type) may be null.
  components AS (
    SELECT n.nspname || '.' || t.typname AS name,
           jsonb_strip_nulls(jsonb_build_object(
             'type', 'object',
             'description', th.description,
             'properties', (
               SELECT jsonb_object_agg(a.attname, jsonb_strip_nulls(
                        CASE WHEN a.attnotnull OR coalesce(th.not_null && ARRAY['*', CAST(a.attname AS text)], false)
                                  OR c.schema = CAST('{}' AS jsonb)
                               THEN c.schema
                             ELSE jsonb_build_object('anyOf', jsonb_build_array(c.schema, jsonb_build_object('type', 'null')))
                        END || jsonb_build_object('description', ch.description)))
               FROM pg_attribute a
               JOIN schema_of s ON s.type_oid = a.atttypid
               LEFT JOIN hints ch ON ch.comment = col_description(a.attrelid, a.attnum)
               -- @schema on a json/jsonb column only.
               CROSS JOIN LATERAL (
                 SELECT coalesce(CASE WHEN a.atttypid IN (CAST('json' AS regtype), CAST('jsonb' AS regtype))
                                      THEN ch.schema END, s.schema) AS schema
               ) c
               WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped),
             'required', (
               SELECT jsonb_agg(a.attname ORDER BY a.attnum)
               FROM pg_attribute a
               WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped),
             -- unobase types ($2) only: a view or a composite type (CREATE TYPE), not a table, for its TypeScript name.
             'x-kind', CASE WHEN CAST($2 AS boolean) THEN (
               SELECT CASE WHEN k.relkind = 'c' THEN 'type' WHEN k.relkind IN ('v', 'm') THEN 'view' END
               FROM pg_class k WHERE k.oid = t.typrelid) END,
             'additionalProperties', false)) AS schema
    FROM needed nd
    JOIN pg_type t ON t.oid = nd.type_oid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    LEFT JOIN hints th ON th.comment = coalesce(obj_description(t.typrelid, 'pg_class'), obj_description(t.oid, 'pg_type'))
    WHERE t.typtype = 'c'
    UNION ALL
    -- Enums: their values, in their order (none: an empty list, nothing matches), and their comment without hint lines.
    SELECT n.nspname || '.' || t.typname,
           jsonb_strip_nulls(jsonb_build_object(
             'type', 'string',
             'enum', coalesce((SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid),
                              CAST('[]' AS jsonb)),
             'description', nullif(btrim(regexp_replace(replace(obj_description(t.oid, 'pg_type'), E'\r\n', E'\n'), '(^|\n)@(not-null|nullable|schema|method|public|max-body-size-kb)([ \t][^\n]*)?(?=\n|$)', '', 'g'), E' \t\n'), '')))
    FROM needed nd
    JOIN pg_type t ON t.oid = nd.type_oid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typtype = 'e'
  ),
  args AS (
    SELECT fn.oid,
           a.name,
           s.schema,
           -- In a body: null too when its default is NULL, which says that the function takes it.
           CASE WHEN s.schema <> CAST('{}' AS jsonb) AND pg_get_function_arg_default(fn.oid, CAST(a.pos AS integer)) ~ '^NULL(::|$)'
                THEN jsonb_build_object('anyOf', jsonb_build_array(s.schema, jsonb_build_object('type', 'null')))
                ELSE s.schema END AS body_schema,
           a.pos <= fn.arg_count - fn.default_count AS required,
           a.pos
    FROM fn
    CROSS JOIN LATERAL unnest(fn.arg_names, fn.arg_types) WITH ORDINALITY AS a(name, type_oid, pos)
    JOIN schema_of s ON s.type_oid = a.type_oid
  ),
  -- RETURNS TABLE (…) of several columns (a record): the row, inline.
  out_rows AS (
    SELECT fn.oid,
           jsonb_build_object(
             'type', 'object',
             'properties', jsonb_object_agg(o.name,
               CASE WHEN coalesce(h.not_null && ARRAY['*', o.name], false) OR c.schema = CAST('{}' AS jsonb) THEN c.schema
                    ELSE jsonb_build_object('anyOf', jsonb_build_array(c.schema, jsonb_build_object('type', 'null')))
               END),
             'required', jsonb_agg(o.name ORDER BY o.pos),
             'additionalProperties', false) AS schema
    FROM fn
    CROSS JOIN LATERAL unnest(fn.out_names, fn.out_types) WITH ORDINALITY AS o(name, type_oid, pos)
    JOIN schema_of s ON s.type_oid = o.type_oid
    LEFT JOIN hints h ON h.comment = fn.raw_comment
    -- @schema col {…} on the function, for a json/jsonb column.
    CROSS JOIN LATERAL (
      SELECT coalesce(CASE WHEN o.type_oid IN (CAST('json' AS regtype), CAST('jsonb' AS regtype))
                           THEN h.column_schemas -> o.name END, s.schema) AS schema
    ) c
    WHERE fn.ret = CAST('record' AS regtype)
    GROUP BY fn.oid
  ),
  operations AS (
    SELECT fn.name,
           -- GET: the arguments as query parameters (an array: its name repeated, OpenAPI's form style).
           coalesce((SELECT jsonb_agg(jsonb_build_object('name', args.name, 'in', 'query', 'required', args.required,
                                                         'schema', args.schema) ORDER BY args.pos)
                     FROM args WHERE args.oid = fn.oid), CAST('[]' AS jsonb)) AS query_parameters,
           jsonb_strip_nulls(jsonb_build_object(
             'tags', jsonb_build_array('functions'),
             'operationId', fn.name,
             'summary', nullif(split_part(h.description, E'\n', 1), ''),
             'description', h.description,
             'security', CASE WHEN CAST(CAST(CAST($1 AS text) AS jsonb) -> fn.name ->> 'public' AS boolean)
                              THEN CAST('[{}, {"session": []}, {"bearer": []}]' AS jsonb)
                              ELSE CAST('[{"session": []}, {"bearer": []}]' AS jsonb) END,
             'x-max-body-size-kb', CAST(CAST($1 AS text) AS jsonb) -> fn.name -> 'maxBodySizeKb',
             'x-nullable', CASE WHEN h.nullable AND NOT fn.returns_set AND fn.ret <> CAST('void' AS regtype) THEN true END,
             'requestBody', jsonb_build_object(
               'required', EXISTS (SELECT 1 FROM args WHERE args.oid = fn.oid AND args.required),
               'content', jsonb_build_object('application/json', jsonb_build_object('schema', jsonb_strip_nulls(jsonb_build_object(
                 'type', 'object',
                 'properties', coalesce(
                   (SELECT jsonb_object_agg(args.name, args.body_schema) FROM args WHERE args.oid = fn.oid),
                   CAST('{}' AS jsonb)),
                 'required', (SELECT jsonb_agg(args.name ORDER BY args.pos) FROM args WHERE args.oid = fn.oid AND args.required),
                 'additionalProperties', false))))),
             'responses', CASE
               WHEN NOT fn.returns_set AND fn.ret = CAST('void' AS regtype) THEN
                 jsonb_build_object('204', jsonb_build_object('description', 'Done (the function returns void)'))
               ELSE
                 jsonb_build_object('200', jsonb_build_object(
                   'description', 'The result of the function',
                   'content', jsonb_build_object('application/json', jsonb_build_object('schema',
                     CASE
                       -- SETOF: an array; rows are never null, single values may be.
                       WHEN fn.returns_set AND o.schema IS NOT NULL THEN jsonb_build_object('type', 'array', 'items', o.schema)
                       WHEN fn.returns_set THEN jsonb_build_object('type', 'array', 'items',
                         CASE WHEN rt.typtype = 'c' OR r.schema = CAST('{}' AS jsonb) THEN r.schema
                              ELSE jsonb_build_object('anyOf', jsonb_build_array(r.schema, jsonb_build_object('type', 'null')))
                         END)
                       WHEN r.schema = CAST('{}' AS jsonb) THEN r.schema
                       -- A function can always return null.
                       ELSE jsonb_build_object('anyOf', jsonb_build_array(r.schema, jsonb_build_object('type', 'null')))
                     END))))
             END || jsonb_build_object(
               '400', jsonb_build_object('$ref', '#/components/responses/FunctionBadRequest'),
               '401', jsonb_build_object('$ref', '#/components/responses/Unauthorized'),
               '403', jsonb_build_object('$ref', '#/components/responses/Forbidden'),
               '404', jsonb_build_object('$ref', '#/components/responses/FunctionNotFound'),
               '409', jsonb_build_object('$ref', '#/components/responses/FunctionConflict'),
               '413', jsonb_build_object('$ref', '#/components/responses/PayloadTooLarge'),
               '500', jsonb_build_object('$ref', '#/components/responses/InternalError'),
               '504', jsonb_build_object('$ref', '#/components/responses/FunctionTimeout')))) AS operation
    FROM fn
    JOIN pg_type rt ON rt.oid = fn.ret
    LEFT JOIN hints h ON h.comment = fn.raw_comment
    -- A json/jsonb result: the @schema of the function's comment, if any.
    LEFT JOIN LATERAL (
      SELECT coalesce(CASE WHEN fn.ret IN (CAST('json' AS regtype), CAST('jsonb' AS regtype)) THEN h.schema END,
                      sr.schema) AS schema
      FROM schema_of sr WHERE sr.type_oid = fn.ret
    ) r ON true
    LEFT JOIN out_rows o ON o.oid = fn.oid
  )
SELECT CAST(jsonb_build_object(
         'paths', coalesce(
           (SELECT jsonb_object_agg('/api/rpc/' || o.name, methods.operations)
            FROM operations o
            CROSS JOIN LATERAL (
              SELECT jsonb_object_agg(
                       m.method,
                       CASE WHEN m.method = 'get'
                            THEN (o.operation - 'requestBody' - 'x-max-body-size-kb') #- CAST('{responses,413}' AS text[]) || jsonb_build_object('parameters', o.query_parameters)
                            ELSE o.operation END
                       || jsonb_build_object('operationId', CASE WHEN m.pos = 1 THEN o.name ELSE o.name || '.' || m.method END)
                     ) AS operations
              FROM jsonb_array_elements_text(CAST(CAST($1 AS text) AS jsonb) -> o.name -> 'methods') WITH ORDINALITY AS m(method, pos)
            ) methods
            WHERE methods.operations IS NOT NULL),
           CAST('{}' AS jsonb)),
         'schemas', coalesce(
           (SELECT jsonb_object_agg(name, schema) FROM components),
           CAST('{}' AS jsonb))) AS text) AS document
