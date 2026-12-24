import type { DescribedEndpoints } from '@unobase/core/internal';
import type { AuthContext } from 'better-auth';
import { openAPI } from 'better-auth/plugins';

/**
 * Better Auth's endpoints for the API's documentation (docs/database/openapi.md): its own, its plugins' and the project's,
 * but those that aren't served, as its openAPI plugin describes them. The plugin itself isn't served.
 */
export async function describeEndpoints(context: AuthContext): Promise<DescribedEndpoints> {
  const described = await openAPI().endpoints.generateOpenAPISchema({ context });
  // Its schemas next to ours, which has a User too: `auth.User`, as a table is `public.projects`.
  const { paths, components } = JSON.parse(
    JSON.stringify(described).replaceAll('"#/components/schemas/', '"#/components/schemas/auth.'),
  ) as { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, unknown> } };
  const tags = new Set<string>();
  for (const operation of Object.values(paths).flatMap((item) => Object.values(item))) {
    // A section for each plugin, by its id.
    operation.tags = operation.tags.map((tag) => (tag === 'Default' ? 'auth' : `auth: ${tag.toLowerCase()}`));
    for (const tag of operation.tags) tags.add(tag);
    // A project's own operation may have the same id. The login is the document's: a cookie or a token.
    delete operation.operationId;
    delete operation.security;
  }
  tags.delete('auth');
  return {
    tags: [...tags],
    paths: Object.fromEntries(Object.entries(paths).map(([path, item]) => [`/api/auth${path}`, item])),
    schemas: Object.fromEntries(Object.entries(components.schemas).map(([name, schema]) => [`auth.${name}`, schema])),
  };
}

interface Operation {
  tags: string[];
  operationId?: string;
  security?: unknown;
}
