import { inject } from '@angular/core';
import { type ActivatedRouteSnapshot, RedirectCommand, type ResolveFn, Router, type Routes } from '@angular/router';

import { Docs, type NavItem } from './docs';
import { type Doc, shorten } from './markdown';

/** The two pages the site makes, which docs/README.md doesn't describe in a line. */
const DESCRIPTIONS: Record<string, string> = {
  '/docs':
    'Every Unobase doc, by section: getting started, the database, authentication, storage, realtime, jobs, email, deploying and contributing.',
  '/docs/quick-start':
    'Unobase in four steps: a unobase/ folder and PostgreSQL in Docker, a SQL function, your backend with the features you need, and the client calling it.',
};

/** A doc's title, as in the tab. */
export function docTitle(doc: Doc): string {
  return doc.title.includes('Unobase') ? doc.title : `${doc.title} · Unobase docs`;
}

/** What a doc page shows: the doc, and the pages before and after it in the sidebar. */
export interface DocPageData {
  doc: Doc;
  /** What the page is, for search engines and link previews: docs/README.md's line, else its first paragraph. */
  description: string;
  previous?: NavItem;
  next?: NavItem;
}

/** The page's path, from its route and its parents': /docs/auth/login-server. */
function pathOf(route: ActivatedRouteSnapshot): string {
  return `/${route.pathFromRoot.flatMap((r) => r.url.map((segment) => segment.path)).join('/')}`;
}

const page: ResolveFn<DocPageData> = async (route) => {
  const docs = inject(Docs);
  const path = pathOf(route);
  const file = docs.fileFor(path);
  if (!file) {
    const router = inject(Router);
    return new RedirectCommand(router.parseUrl('/not-found'), { skipLocationChange: true }) as never;
  }
  const [doc, nav, summary] = await Promise.all([docs.load(file), docs.nav(), docs.summary(path)]);
  const order = nav.flatMap((section) => section.items);
  const at = order.findIndex((item) => item.route === path);
  const description = shorten(DESCRIPTIONS[path] ?? summary ?? doc.description, 160);
  return { doc, description, previous: order[at - 1], next: at >= 0 ? order[at + 1] : undefined };
};

const title: ResolveFn<string> = async (route) => {
  const docs = inject(Docs);
  const file = docs.fileFor(pathOf(route));
  if (!file) return 'Page not found · Unobase';
  return docTitle(await docs.load(file));
};

const child = (path: string) => ({
  path,
  loadComponent: () => import('./doc-page').then((m) => m.DocPage),
  resolve: { page },
  title,
});

/** /docs, /docs/deploy, /docs/auth/login-server…: the layout (the sidebar) and the page. */
export const docsRoutes: Routes = [
  {
    path: '',
    loadComponent: () => import('./docs-layout').then((m) => m.DocsLayout),
    resolve: { nav: () => inject(Docs).nav() },
    children: [child(''), child(':section'), child(':section/:page')],
  },
];
