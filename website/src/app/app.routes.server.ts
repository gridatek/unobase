import { inject } from '@angular/core';
import { RenderMode, ServerRoute } from '@angular/ssr';

import { checkDocs } from './docs/check-docs';
import { Docs } from './docs/docs';

/** The docs' pages whose path has `depth` parts after /docs/, as route parameters; the docs checked first. */
async function docPages(depth: 1 | 2): Promise<Record<string, string>[]> {
  const docs = inject(Docs);
  await checkDocs(docs);
  return docs.pages
    .map((page) => page.route.split('/').slice(2))
    .filter((parts) => parts.length === depth)
    .map(([section, page]): Record<string, string> => (depth === 1 ? { section } : { section, page }));
}

export const serverRoutes: ServerRoute[] = [
  { path: 'docs/:section', renderMode: RenderMode.Prerender, getPrerenderParams: () => docPages(1) },
  { path: 'docs/:section/:page', renderMode: RenderMode.Prerender, getPrerenderParams: () => docPages(2) },
  { path: '**', renderMode: RenderMode.Prerender },
];
