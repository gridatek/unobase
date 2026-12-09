import { Route } from '@angular/router';

import { SITE } from './seo/seo';

export const appRoutes: Route[] = [
  {
    path: '',
    title: SITE.title,
    loadComponent: () => import('./pages/home/home-page').then((m) => m.HomePage),
  },
  {
    path: 'docs',
    loadChildren: () => import('./docs/docs-routes').then((m) => m.docsRoutes),
  },
  {
    path: 'not-found',
    title: 'Page not found · Unobase',
    loadComponent: () => import('./pages/not-found/not-found-page').then((m) => m.NotFoundPage),
  },
  {
    path: '**',
    title: 'Page not found · Unobase',
    loadComponent: () => import('./pages/not-found/not-found-page').then((m) => m.NotFoundPage),
  },
];
