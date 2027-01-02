import { Component, resource } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

import { Problem } from '../layout/problem';
import { adminApi } from './admin-api';

/** The project's tables (docs/features/admin.md, "The tables"), and the rows of the one chosen (table-rows.ts). */
@Component({
  selector: 'app-tables-page',
  imports: [Problem, RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <h1 class="text-2xl font-semibold tracking-tight">Tables</h1>
    <app-problem [text]="tables.error()?.message" />
    @if (tables.hasValue()) {
      <div class="flex flex-col gap-6 lg:flex-row lg:items-start">
        <nav aria-label="Tables" class="shrink-0 lg:w-52">
          <ul class="flex max-h-48 flex-col gap-1 overflow-y-auto text-sm lg:max-h-none">
            @for (table of tables.value(); track table.name) {
              <li>
                <!-- As the same user in the next one. -->
                <a
                  class="block truncate rounded-md px-2 py-1 hover:bg-muted"
                  [routerLink]="['/tables', table.name]"
                  queryParamsHandling="preserve"
                  routerLinkActive="bg-muted font-medium"
                  ariaCurrentWhenActive="page"
                  >{{ table.name }}</a
                >
              </li>
            } @empty {
              <li class="text-muted-foreground">No tables yet: write one in a migration.</li>
            }
          </ul>
        </nav>
        <div class="flex min-w-0 flex-1 flex-col gap-4"><router-outlet class="hidden" /></div>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class TablesPage {
  readonly tables = resource({ loader: ({ abortSignal }) => adminApi.tables(abortSignal) });
}
