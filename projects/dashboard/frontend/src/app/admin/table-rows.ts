import { DecimalPipe } from '@angular/common';
import { Component, computed, type ElementRef, inject, input, linkedSignal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import {
  ScBadge,
  ScButton,
  ScField,
  ScInput,
  ScLabel,
  ScNativeSelect,
  ScNativeSelectContainer,
  ScNativeSelectIcon,
  ScNativeSelectOption,
  ScTable,
  ScTableBody,
  ScTableCell,
  ScTableContainer,
  ScTableHeader,
  ScTableHeaderCell,
  ScTableRow,
} from '@semantic-components/ui';
import { SiChevronDownIcon } from '@semantic-icons/lucide-icons';

import { Problem } from '../layout/problem';
import { adminApi, type TableColumn } from './admin-api';
import { pages } from './list-parts';
import { TablesPage } from './tables-page';

/** The rows of a table: everyone's, or those that a user or a visitor sees, by the table's policies. Only to read. */
@Component({
  selector: 'app-table-rows',
  imports: [
    DecimalPipe,
    Problem,
    ScBadge,
    ScButton,
    ScField,
    ScInput,
    ScLabel,
    ScNativeSelect,
    ScNativeSelectContainer,
    ScNativeSelectIcon,
    ScNativeSelectOption,
    ScTable,
    ScTableBody,
    ScTableCell,
    ScTableContainer,
    ScTableHeader,
    ScTableHeaderCell,
    ScTableRow,
    SiChevronDownIcon,
  ],
  template: `
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="me-auto text-lg font-semibold break-all">{{ name() }}</h2>
      @if (about(); as about) {
        @if (about.rows !== null) {
          <span class="text-sm text-muted-foreground">About {{ about.rows | number }} rows</span>
        }
        @if (!about.rowLevelSecurity) {
          <span scBadge variant="outline">No row-level security</span>
        }
      }
    </div>
    <form class="flex flex-wrap items-end gap-3" (submit)="$event.preventDefault(); show(typed()?.nativeElement?.value ?? '')">
      <div scField class="w-auto">
        <label scLabel>See as</label>
        <div scNativeSelectContainer>
          <select #select scNativeSelect (change)="choose(select.value)">
            @for (one of whose; track one.who) {
              <option scNativeSelectOption [value]="one.who" [selected]="one.who === who()">{{ one.label }}</option>
            }
          </select>
          <svg siChevronDownIcon scNativeSelectIcon></svg>
        </div>
      </div>
      @if (who() === 'user') {
        <div scField class="w-64">
          <label scLabel>Their email</label>
          <input #email scInput type="email" required [value]="user()" />
        </div>
        <button scButton type="submit" variant="outline">See</button>
      }
    </form>
    <app-problem [text]="list.error()?.message" />
    @if (list.shown(); as found) {
      @if (list.current() && (who() !== 'user' || user())) {
        @if (found.columns.length) {
          <div scTableContainer>
            <table scTable>
              <thead scTableHeader>
                <tr scTableRow>
                  @for (column of found.columns; track column.name) {
                    <th scTableHeaderCell>
                      {{ column.name }} <span class="font-normal text-muted-foreground">{{ column.type }}</span>
                    </th>
                  }
                </tr>
              </thead>
              <tbody scTableBody>
                @for (row of found.rows; track $index) {
                  <tr scTableRow>
                    @for (value of row; track $index) {
                      <td scTableCell class="max-w-80 truncate font-mono text-xs" [title]="value ?? ''">
                        @if (value === null) {
                          <span class="text-muted-foreground italic">null</span>
                        } @else {
                          {{ value }}
                        }
                      </td>
                    }
                  </tr>
                } @empty {
                  <tr scTableRow>
                    <td scTableCell [attr.colspan]="found.columns.length" class="h-24 text-center text-muted-foreground">No rows</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <div class="flex items-center justify-end gap-2 text-sm text-muted-foreground">
            @if (key(found.columns); as key) {
              <span>The last {{ key }} first, 100 at a time</span>
              <button scButton size="sm" variant="outline" [disabled]="!found.before && !list.error()" (click)="list.show('')">First</button>
              <button scButton size="sm" variant="outline" [disabled]="!found.older" (click)="list.show(found.older ?? '')">Next 100</button>
            } @else if (found.rows.length === 100) {
              <span>100 rows only, in no order: this table has no primary key</span>
            }
          </div>
        } @else {
          <p class="text-sm text-muted-foreground">No request may read this table: the database gives it no right to.</p>
        }
      }
    }
  `,
  host: { class: 'contents' },
})
export class TableRows {
  /** The address's: the table, and `?as=`, a user's email or `visitor`. */
  readonly name = input.required<string>();
  readonly as = input('', { transform: (as?: string) => as ?? '' });
  protected readonly whose = [
    { who: 'everyone', label: 'Everyone' },
    { who: 'user', label: 'A user' },
    { who: 'visitor', label: 'A visitor' },
  ];
  protected readonly user = computed(() => (this.as() === 'visitor' ? '' : this.as()));
  /** As chosen, then as the address says: a user's email comes after the choice. */
  protected readonly who = linkedSignal<string>(() => (this.as() === 'visitor' ? 'visitor' : this.as() ? 'user' : 'everyone'));
  protected readonly typed = viewChild<ElementRef<HTMLInputElement>>('email');
  private readonly tables = inject(TablesPage).tables;
  protected readonly about = computed(() => this.tables.value()?.find(({ name }) => name === this.name()));
  protected readonly list = pages(() => ({ name: this.name(), as: this.as() }), adminApi.table);
  private readonly router = inject(Router);

  protected choose(who: string): void {
    this.who.set(who);
    if (who !== 'user') this.show(who === 'visitor' ? who : '');
  }

  protected show(as: string): void {
    void this.router.navigate([], { queryParams: { as: as.trim() || null } });
  }

  protected key(columns: TableColumn[]): string {
    return columns.filter(({ key }) => key).map(({ name }) => name).join(', ');
  }
}
