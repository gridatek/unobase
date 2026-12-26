import type { Db } from '@unobase/core';
import { DOCS } from '@unobase/core/internal';
import type { FunctionRegistry } from '@unobase/rpc';
import type { ErrorObject, ValidateFunction } from 'ajv/dist/2020.js';

import { absolute, messageOf, pathOf, schemas } from './arguments.ts';
import { openApiDocument } from './routes.ts';
import { type Schema, withoutNull } from './types.ts';

type Say = (name: string, json: string) => void;

/**
 * The results of the SQL functions, checked against the schemas their types are made from (docs/database/openapi.md,
 * "Hints"): PostgreSQL holds no function to a hint. What doesn't fit is said in the log, once; the answer is the same,
 * also when the check itself fails (the database doesn't answer): the next call tries again.
 */
export function resultsCheck(db: Db, functions: FunctionRegistry): (name: string, json: string) => Promise<void> {
  let read: { functions: unknown; say: Promise<Say> } | undefined;
  return async (name, json) => {
    try {
      // Another list after a migration, whose hints may have changed.
      const current = await functions.all();
      if (read?.functions !== current) read = { functions: current, say: readHints(db, functions) };
      (await read.say)(name, json);
    } catch (e) {
      read = undefined;
      console.warn(`Unobase: fn.${name}'s result wasn't checked: ${(e as Error).message}`);
    }
  };
}

async function readHints(db: Db, functions: FunctionRegistry): Promise<Say> {
  const { paths, components } = await openApiDocument(db, functions);
  // Not the formats: PostgreSQL's own values (`infinity`, a time without a zone) are right, and no JSON Schema format.
  const ajv = schemas({ components }, { validateFormats: false });
  const said = new Set<string>();
  const sayOnce = (problem: string, text: string) => {
    if (said.has(problem)) return;
    said.add(problem);
    console.warn(`Unobase: ${text}`);
  };
  const compile = (name: string): ValidateFunction => {
    const [operation] = Object.values(paths![`/api/rpc/${name}`] as Record<string, Operation>);
    try {
      const { schema } = operation!.responses['200'].content['application/json'];
      // As the types: null only when @nullable says it.
      return ajv.compile(absolute(operation!['x-nullable'] ? schema : withoutNull(schema)) as object);
    } catch (e) {
      sayOnce(name, `fn.${name}'s result can't be checked, its @schema isn't a JSON Schema: ${(e as Error).message}`);
      return ajv.compile({});
    }
  };
  const checks = new Map<string, ValidateFunction>();
  return (name, json) => {
    const check = checks.get(name) ?? compile(name);
    checks.set(name, check);
    if (check(JSON.parse(json))) return;
    const error = check.errors![0]!;
    const what = messageOf(error) + (error.keyword === 'type' ? `, got ${typeOf(error)}` : '');
    const path = pathOf(error).join('.');
    sayOnce(
      `${name} ${error.schemaPath} ${what}`,
      `fn.${name} doesn't answer what its types say: ${path || 'the result'} ${what}. ` +
        `Fix the function, or ${!path && error.data === null ? 'say @nullable in its comment' : 'its hints'} (${DOCS}/database/openapi.md)`,
    );
  };
}

interface Operation {
  'x-nullable'?: boolean;
  responses: { '200': { content: { 'application/json': { schema: Schema } } } };
}

const typeOf = ({ data }: ErrorObject): string => (data === null ? 'null' : Array.isArray(data) ? 'array' : typeof data);
