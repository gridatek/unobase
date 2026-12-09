import { Route } from '@angular/router';

export const appRoutes: Route[] = [
  {
    path: '',
    title: 'Unobase: build apps faster on PostgreSQL',
    loadComponent: () => import('./pages/home-page').then((m) => m.HomePage),
  },
];
