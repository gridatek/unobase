-- The exposed SQL functions as OpenAPI 3.1 (docs/openapi.md), for GET /openapi.json in dev mode.
-- Every backend runs this same query, so they all serve the same document.
--
-- One parameter, $1: a JSON array of the names of the exposed functions (the backend's function registry decides
-- which functions are exposed; this query only describes them).
-- Returns one row, one column, as text: {"paths": {"/rpc/<name>": ...}, "schemas": {"<schema>.<type>": ...}}.
--
-- Types (PostgreSQL to JSON Schema, as the backends send them with to_jsonb):
--   text, varchar, char, name -> string; uuid -> string uuid; timestamp(tz) -> string date-time; date -> string date;
--   smallint, integer, bigint -> integer; numeric, real, double precision -> number; boolean -> boolean;
--   json, jsonb -> any; T[] -> array of T; enum -> string enum; domain -> its base type;
--   table or composite type -> a $ref to its schema under components.schemas; anything else -> string.
-- RETURNS TABLE (…) of several columns: an object of those columns, inline (each may be null: a function's columns
-- can't be declared NOT NULL). Of one column: its values, as SETOF that type.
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
           obj_description(p.oid, 'pg_proc')               AS comment
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND p.proname IN (SELECT jsonb_array_elements_text(CAST(CAST($1 AS text) AS jsonb)))
  ),
  -- Every type the document needs: arguments, results, and what they contain (array elements, domain base types,
  -- composite columns), recursively.
  needed (type_oid) AS (
    SELECT ret FROM fn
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
             WHEN t.typtype = 'e' THEN jsonb_build_object(
               'type', 'string',
               'enum', (SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid))
             WHEN t.typtype = 'c' THEN jsonb_build_object('$ref', '#/components/schemas/' || n.nspname || '.' || t.typname)
             WHEN t.typname IN ('int2', 'int4', 'int8') THEN jsonb_build_object('type', 'integer')
             WHEN t.typname IN ('numeric', 'float4', 'float8') THEN jsonb_build_object('type', 'number')
             WHEN t.typname = 'bool' THEN jsonb_build_object('type', 'boolean')
             WHEN t.typname IN ('json', 'jsonb') THEN CAST('{}' AS jsonb)
             WHEN t.typname = 'uuid' THEN jsonb_build_object('type', 'string', 'format', 'uuid')
             WHEN t.typname IN ('timestamptz', 'timestamp') THEN jsonb_build_object('type', 'string', 'format', 'date-time')
             WHEN t.typname = 'date' THEN jsonb_build_object('type', 'string', 'format', 'date')
             ELSE jsonb_build_object('type', 'string')
           END AS schema
    FROM needed nd
    JOIN pg_type t ON t.oid = nd.type_oid
    JOIN pg_namespace n ON n.oid = t.typnamespace
  ),
  -- A domain stands for its base type.
  resolved AS (
    SELECT t.oid AS type_oid, CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END AS target
    FROM needed nd
    JOIN pg_type t ON t.oid = nd.type_oid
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
  -- Tables and composite types: shared schemas. Every column is present in the JSON (null when NULL), so all are
  -- required; columns without NOT NULL may be null.
  components AS (
    SELECT n.nspname || '.' || t.typname AS name,
           jsonb_strip_nulls(jsonb_build_object(
             'type', 'object',
             'description', obj_description(t.typrelid, 'pg_class'),
             'properties', (
               SELECT jsonb_object_agg(a.attname, jsonb_strip_nulls(
                        CASE WHEN a.attnotnull OR s.schema = CAST('{}' AS jsonb) THEN s.schema
                             ELSE jsonb_build_object('anyOf', jsonb_build_array(s.schema, jsonb_build_object('type', 'null')))
                        END || jsonb_build_object('description', col_description(a.attrelid, a.attnum))))
               FROM pg_attribute a
               JOIN schema_of s ON s.type_oid = a.atttypid
               WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped),
             'required', (
               SELECT jsonb_agg(a.attname ORDER BY a.attnum)
               FROM pg_attribute a
               WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped),
             'additionalProperties', false)) AS schema
    FROM needed nd
    JOIN pg_type t ON t.oid = nd.type_oid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typtype = 'c'
  ),
  args AS (
    SELECT fn.oid,
           a.name,
           s.schema,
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
               CASE WHEN s.schema = CAST('{}' AS jsonb) THEN s.schema
                    ELSE jsonb_build_object('anyOf', jsonb_build_array(s.schema, jsonb_build_object('type', 'null')))
               END),
             'required', jsonb_agg(o.name ORDER BY o.pos),
             'additionalProperties', false) AS schema
    FROM fn
    CROSS JOIN LATERAL unnest(fn.out_names, fn.out_types) WITH ORDINALITY AS o(name, type_oid, pos)
    JOIN schema_of s ON s.type_oid = o.type_oid
    WHERE fn.ret = CAST('record' AS regtype)
    GROUP BY fn.oid
  ),
  operations AS (
    SELECT fn.name,
           jsonb_strip_nulls(jsonb_build_object(
             'tags', jsonb_build_array('functions'),
             'operationId', fn.name,
             'summary', nullif(split_part(fn.comment, E'\n', 1), ''),
             'description', fn.comment,
             'security', CAST('[{}, {"session": []}, {"bearer": []}]' AS jsonb),
             'requestBody', jsonb_build_object(
               'required', EXISTS (SELECT 1 FROM args WHERE args.oid = fn.oid AND args.required),
               'content', jsonb_build_object('application/json', jsonb_build_object('schema', jsonb_strip_nulls(jsonb_build_object(
                 'type', 'object',
                 'properties', coalesce(
                   (SELECT jsonb_object_agg(args.name, args.schema) FROM args WHERE args.oid = fn.oid),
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
               '403', jsonb_build_object('$ref', '#/components/responses/Forbidden'),
               '500', jsonb_build_object('$ref', '#/components/responses/InternalError')))) AS operation
    FROM fn
    JOIN pg_type rt ON rt.oid = fn.ret
    LEFT JOIN schema_of r ON r.type_oid = fn.ret
    LEFT JOIN out_rows o ON o.oid = fn.oid
  )
SELECT CAST(jsonb_build_object(
         'paths', coalesce(
           (SELECT jsonb_object_agg('/rpc/' || name, jsonb_build_object('post', operation)) FROM operations),
           CAST('{}' AS jsonb)),
         'schemas', coalesce(
           (SELECT jsonb_object_agg(name, schema) FROM components),
           CAST('{}' AS jsonb))) AS text) AS document
