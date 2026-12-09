import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { ScLink } from '@semantic-components/ui';

import { LINKS } from '../links';
import { Logo } from './logo';
import { ThemeToggle } from './theme-toggle';

@Component({
  selector: 'app-site-header',
  imports: [RouterLink, RouterLinkActive, ScLink, Logo, ThemeToggle],
  template: `
    <header class="border-b">
      <nav aria-label="Main" class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
        <a routerLink="/" class="flex items-center gap-2.5 text-lg font-semibold">
          <app-logo />
          Unobase
        </a>
        <div class="flex items-center gap-4 text-sm sm:gap-6">
          <a
            [routerLink]="links.docs"
            routerLinkActive="text-foreground"
            class="text-muted-foreground hover:text-foreground"
            >Docs</a
          >
          <a [routerLink]="links.deploy" class="hidden text-muted-foreground hover:text-foreground sm:inline">Guides</a>
          <a [href]="links.github" class="hidden text-muted-foreground hover:text-foreground sm:inline">GitHub</a>
          <app-theme-toggle />
          <a scLink variant="button" [routerLink]="links.getStarted">Get started</a>
        </div>
      </nav>
    </header>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SiteHeader {
  protected readonly links = LINKS;
}
