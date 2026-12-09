import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ScLink } from '@semantic-components/ui';

import { LINKS } from '../links';
import { Logo } from './logo';
import { ThemeToggle } from './theme-toggle';

@Component({
  selector: 'app-site-header',
  imports: [RouterLink, ScLink, Logo, ThemeToggle],
  template: `
    <header class="border-b">
      <nav aria-label="Main" class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-4">
        <a routerLink="/" class="flex items-center gap-2.5 text-lg font-semibold">
          <app-logo />
          Unobase
        </a>
        <div class="flex flex-wrap items-center gap-6 text-sm">
          <a [href]="links.docs" class="text-muted-foreground hover:text-foreground">Docs</a>
          <a [href]="links.deploy" class="text-muted-foreground hover:text-foreground">Guides</a>
          <a [href]="links.github" class="text-muted-foreground hover:text-foreground">GitHub</a>
          <app-theme-toggle />
          <a scLink variant="button" [href]="links.getStarted">Get started</a>
        </div>
      </nav>
    </header>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SiteHeader {
  protected readonly links = LINKS;
}
