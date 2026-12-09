import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ScLink } from '@semantic-components/ui';

import { Seo } from '../../seo/seo';

/** A page the site doesn't have: prerendered as /not-found, which the host serves for unknown addresses. */
@Component({
  selector: 'app-not-found-page',
  imports: [RouterLink, ScLink],
  template: `
    <main class="mx-auto flex max-w-7xl flex-col items-center gap-5 px-4 sm:px-6 py-32 text-center">
      <p class="m-0 font-mono text-sm text-muted-foreground">404</p>
      <h1 class="m-0 text-4xl font-semibold tracking-tight">This page doesn't exist</h1>
      <p class="m-0 max-w-md text-muted-foreground">It may have moved: the docs are all listed on their overview.</p>
      <div class="flex flex-wrap justify-center gap-3">
        <a scLink variant="button" size="lg" routerLink="/docs">The docs</a>
        <a scLink variant="outline" size="lg" routerLink="/">Home</a>
      </div>
    </main>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotFoundPage {
  constructor() {
    inject(Seo).set({
      path: '/not-found',
      title: 'Page not found · Unobase',
      description: 'This page of unobase.dev does not exist.',
      noindex: true,
    });
  }
}
