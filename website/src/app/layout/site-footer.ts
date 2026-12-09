import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { LINKS } from '../links';
import { fullWidth } from './full-width';

@Component({
  selector: 'app-site-footer',
  imports: [RouterLink],
  template: `
    <footer class="border-t">
      <div
        class="text-muted-foreground mx-auto flex flex-wrap items-center justify-between gap-4 px-4 py-6 text-sm sm:px-6"
        [class.max-w-7xl]="!fullWidth()"
      >
        <span>Unobase · MIT license</span>
        <div class="-mx-2 flex flex-wrap gap-1">
          <a [routerLink]="links.docs" class="px-2 py-2 hover:text-foreground">Docs</a>
          <a [href]="links.github" class="px-2 py-2 hover:text-foreground">GitHub</a>
          <a [href]="links.npm" class="px-2 py-2 hover:text-foreground">npm</a>
          <a [routerLink]="links.contributing" class="px-2 py-2 hover:text-foreground">Contributing</a>
        </div>
      </div>
    </footer>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SiteFooter {
  protected readonly links = LINKS;
  protected readonly fullWidth = fullWidth();
}
