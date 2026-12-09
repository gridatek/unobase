import { Route } from '@angular/router';

export const appRoutes: Route[] = [
  {
    path: '',
    title: 'Unobase: build apps faster on PostgreSQL',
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
