import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

import { type NavSection } from './docs';

/** The docs' pages: the sidebar (a menu on small screens), and the page. */
@Component({
  selector: 'app-docs-layout',
  imports: [NgTemplateOutlet, RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <ng-template #links>
      @for (section of nav(); track section.title) {
        <div class="mb-6">
          <p class="mb-2 px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {{ section.title }}
          </p>
          <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
            @for (item of section.items; track item.route) {
              <li>
                <a
                  [routerLink]="item.route"
                  routerLinkActive="bg-muted font-medium text-foreground"
                  [routerLinkActiveOptions]="{ exact: true }"
                  ariaCurrentWhenActive="page"
                  class="block rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:text-foreground"
                  >{{ item.label }}</a
                >
              </li>
            }
          </ul>
        </div>
      }
    </ng-template>

    <div class="mx-auto flex max-w-7xl gap-10 px-4 sm:px-6">
      <aside class="hidden w-60 shrink-0 lg:block">
        <nav aria-label="Docs" class="sticky top-0 max-h-screen overflow-y-auto py-8 pr-2">
          <ng-container [ngTemplateOutlet]="links" />
        </nav>
      </aside>
      <div class="min-w-0 flex-1">
        <details #menu class="border-b py-1 lg:hidden">
          <summary class="cursor-pointer py-2.5 text-sm font-medium">Docs menu</summary>
          <nav aria-label="Docs" class="pt-4" (click)="menu.open = false">
            <ng-container [ngTemplateOutlet]="links" />
          </nav>
        </details>
        <router-outlet />
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocsLayout {
  readonly nav = input.required<NavSection[]>();
}
