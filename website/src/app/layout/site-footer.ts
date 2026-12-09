import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { LINKS } from '../links';

@Component({
  selector: 'app-site-footer',
  imports: [RouterLink],
  template: `
    <footer class="border-t">
      <div class="text-muted-foreground mx-auto flex max-w-7xl flex-wrap justify-between gap-4 px-6 py-7 text-sm">
        <span>Unobase · MIT license</span>
        <div class="flex flex-wrap gap-5">
          <a [routerLink]="links.docs" class="hover:text-foreground">Docs</a>
          <a [href]="links.github" class="hover:text-foreground">GitHub</a>
          <a [href]="links.npm" class="hover:text-foreground">npm</a>
          <a [routerLink]="links.contributing" class="hover:text-foreground">Contributing</a>
        </div>
      </div>
    </footer>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SiteFooter {
  protected readonly links = LINKS;
}
