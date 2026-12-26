import { DatePipe } from '@angular/common';
import { Component, computed, linkedSignal, resource, signal } from '@angular/core';
import {
  ScBadge,
  ScButton,
  ScTable,
  ScTableBody,
  ScTableCell,
  ScTableContainer,
  ScTableHeader,
  ScTableHeaderCell,
  ScTableRow,
} from '@semantic-components/ui';
import type { UserWithRole } from 'better-auth/plugins';

import { answered, authClient } from '../clients';
import { Problem } from '../layout/problem';
import { latest } from './admin-api';
import { Search } from './list-parts';
import { NewUser } from './new-user';
import { UserPanel } from './user-panel';

const PAGE = 20;

/** The users, by Better Auth's own admin endpoints: a page of them, searched by email, one open in a panel. */
@Component({
  selector: 'app-users-page',
  imports: [
    DatePipe,
    NewUser,
    Problem,
    ScBadge,
    ScButton,
    ScTable,
    ScTableBody,
    ScTableCell,
    ScTableContainer,
    ScTableHeader,
    ScTableHeaderCell,
    ScTableRow,
    Search,
    UserPanel,
  ],
  template: `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-2xl font-semibold tracking-tight">Users</h1>
      <app-new-user (created)="list.reload()" />
    </div>
    <app-search label="Search by email" [(text)]="email" />
    <app-problem [text]="list.error()?.message" />
    @if (found(); as found) {
      <div scTableContainer>
        <table scTable>
          <thead scTableHeader>
            <tr scTableRow>
              <th scTableHeaderCell>User</th>
              <th scTableHeaderCell class="hidden sm:table-cell">Roles</th>
              <th scTableHeaderCell>State</th>
              <th scTableHeaderCell class="hidden sm:table-cell">Signed up</th>
              <th scTableHeaderCell><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody scTableBody>
            @for (user of found.users; track user.id) {
              <tr scTableRow>
                <td scTableCell class="max-w-40 sm:max-w-none">
                  <p class="truncate font-medium">{{ user.name }}</p>
                  <p class="truncate text-muted-foreground">{{ user.email }}</p>
                </td>
                <td scTableCell class="hidden sm:table-cell">{{ user.role?.split(',')?.join(', ') }}</td>
                <td scTableCell>
                  @if (user.banned) {
                    <span scBadge variant="destructive">Banned</span>
                  } @else if (user.emailVerified) {
                    <span scBadge variant="secondary">Confirmed</span>
                  } @else {
                    <span scBadge variant="outline">Not confirmed</span>
                  }
                </td>
                <td scTableCell class="hidden sm:table-cell">{{ user.createdAt | date: 'mediumDate' }}</td>
                <td scTableCell class="text-end">
                  <button
                    scButton
                    size="sm"
                    variant="outline"
                    [attr.aria-label]="'Manage ' + user.email"
                    (click)="open.set(user)"
                  >
                    Manage
                  </button>
                </td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="5" class="h-24 text-center text-muted-foreground">No users</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <div class="flex items-center justify-end gap-2 text-sm text-muted-foreground">
        <span>{{ found.total }} in all</span>
        <button scButton size="sm" variant="outline" [disabled]="page() === 0" (click)="page.set(page() - 1)">
          Previous
        </button>
        <button scButton size="sm" variant="outline" [disabled]="last()" (click)="page.set(page() + 1)">Next</button>
      </div>
    }
    <app-user-panel [(user)]="open" (changed)="list.reload()" />
  `,
  host: { class: 'contents' },
})
export class UsersPage {
  protected readonly email = signal('');
  /** Back to the first one with another search. */
  protected readonly page = linkedSignal<string, number>({ source: this.email, computation: () => 0 });
  protected readonly list = resource({
    params: () => ({ email: this.email().trim().toLowerCase(), page: this.page() }),
    loader: async ({ params: { email, page } }) => {
      const query = {
        ...(email && { searchField: 'email' as const, searchOperator: 'contains' as const, searchValue: email }),
        // Never two alike: by the signup's time, users imported together would be on two pages, or on none.
        sortBy: 'email',
        limit: PAGE,
        offset: page * PAGE,
      };
      const found = answered(await authClient.admin.listUsers({ query }));
      // The last user of the last page is gone: the page before is the last.
      if (page > 0 && found.users.length === 0) this.page.set(Math.max(0, Math.ceil(found.total / PAGE) - 1));
      return found;
    },
  });
  protected readonly found = latest(this.list);
  protected readonly last = computed(() => (this.page() + 1) * PAGE >= (this.found()?.total ?? 0));
  /** The user whose panel is open, wherever they are in the list by now. */
  protected readonly open = signal<UserWithRole | undefined>(undefined);
}
