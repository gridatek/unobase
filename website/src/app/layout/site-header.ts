import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { ScLink } from '@semantic-components/ui';

import { LINKS } from '../links';
import { fullWidth } from './full-width';
import { Logo } from './logo';
import { ThemeToggle } from './theme-toggle';

@Component({
  selector: 'app-site-header',
  imports: [RouterLink, RouterLinkActive, ScLink, Logo, ThemeToggle],
  template: `
    <header class="border-b">
      <nav
        aria-label="Main"
        class="mx-auto flex items-center justify-between gap-3 px-4 py-3 sm:px-6"
        [class.max-w-7xl]="!fullWidth()"
      >
        <a routerLink="/" class="flex items-center gap-2.5 text-lg font-semibold">
          <app-logo />
          Unobase
        </a>
        <div class="flex items-center gap-1 text-sm sm:gap-3">
          <a
            [routerLink]="links.docs"
            routerLinkActive="text-foreground"
            class="rounded-md px-2 py-2 text-muted-foreground hover:text-foreground max-[359px]:hidden"
            >Docs</a
          >
          <a
            [routerLink]="links.deploy"
            class="hidden rounded-md px-2 py-2 text-muted-foreground hover:text-foreground sm:inline"
            >Guides</a
          >
          <a
            [href]="links.github"
            class="hidden rounded-md px-2 py-2 text-muted-foreground hover:text-foreground sm:inline"
            >GitHub</a
          >
          <app-theme-toggle />
          <a scLink variant="button" class="ms-1" [routerLink]="links.getStarted">Get started</a>
        </div>
      </nav>
    </header>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SiteHeader {
  protected readonly links = LINKS;
  protected readonly fullWidth = fullWidth();
}
