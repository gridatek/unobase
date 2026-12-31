import { DatePipe } from '@angular/common';
import { Component, resource, signal } from '@angular/core';
import {
  ScTable,
  ScTableBody,
  ScTableCell,
  ScTableContainer,
  ScTableHeader,
  ScTableHeaderCell,
  ScTableRow,
} from '@semantic-components/ui';

import { Problem } from '../layout/problem';
import { adminApi, latest } from './admin-api';
import { AdminSwitch } from './admin-switch';
import { Search } from './list-parts';

/**
 * The users in external mode (docs/auth/external-auth.md): those who logged in here once, with the roles the project
 * gives them. Their accounts are the login server's, with their passwords and their bans.
 */
@Component({
  selector: 'app-external-users-page',
  imports: [
    AdminSwitch,
    DatePipe,
    Problem,
    ScTable,
    ScTableBody,
    ScTableCell,
    ScTableContainer,
    ScTableHeader,
    ScTableHeaderCell,
    ScTableRow,
    Search,
  ],
  template: `
    <h1 class="text-2xl font-semibold tracking-tight">Users</h1>
    <p class="text-sm text-muted-foreground">
      Those who logged in here once. Their passwords and bans are at the company's login.
    </p>
    <app-search label="Search by email or name" [(text)]="search" />
    <app-problem [text]="list.error()?.message" />
    @if (found(); as users) {
      <div scTableContainer>
        <table scTable>
          <thead scTableHeader>
            <tr scTableRow>
              <th scTableHeaderCell>User</th>
              <th scTableHeaderCell class="hidden sm:table-cell">Roles</th>
              <th scTableHeaderCell class="hidden sm:table-cell">First login</th>
              <th scTableHeaderCell><span class="sr-only">Admin</span></th>
            </tr>
          </thead>
          <tbody scTableBody>
            @for (user of users; track user.id) {
              <tr scTableRow>
                <td scTableCell class="max-w-40 sm:max-w-none">
                  <p class="truncate font-medium">{{ user.name }}</p>
                  <p class="truncate text-muted-foreground">{{ user.email }}</p>
                </td>
                <td scTableCell class="hidden sm:table-cell">{{ user.roles?.join(', ') ?? 'At the login server' }}</td>
                <td scTableCell class="hidden sm:table-cell">{{ user.createdAt | date: 'mediumDate' }}</td>
                <td scTableCell>
                  <!-- In the login server's tokens (auth.external.roles-claim): given there. -->
                  @if (user.roles; as roles) {
                    <app-admin-switch
                      [user]="user"
                      [roles]="roles"
                      [name]="'Admin: ' + user.email"
                      (changed)="list.reload()"
                    />
                  }
                </td>
              </tr>
            } @empty {
              <tr scTableRow>
                <td scTableCell colspan="4" class="h-24 text-center text-muted-foreground">No users</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      @if (users.length === 100) {
        <p class="text-end text-sm text-muted-foreground">The newest 100: search for the others</p>
      }
    }
  `,
  host: { class: 'contents' },
})
export class ExternalUsersPage {
  protected readonly search = signal('');
  protected readonly list = resource({
    params: () => this.search().trim(),
    loader: ({ params, abortSignal }) => adminApi.users(params, abortSignal),
  });
  protected readonly found = latest(this.list);
}
