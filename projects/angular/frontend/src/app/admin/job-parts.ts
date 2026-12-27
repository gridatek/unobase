import { Component, computed, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  ScBadge,
  ScButton,
  ScNativeSelect,
  ScNativeSelectContainer,
  ScNativeSelectIcon,
  ScNativeSelectOption,
  ScToaster,
} from '@semantic-components/ui';
import { SiChevronDownIcon } from '@semantic-icons/lucide-icons';

import { ConfirmDialog } from '../layout/confirm-dialog';
import { adminApi, type Job, JOB_STATUSES } from './admin-api';

/** The jobs of one status, or of any (empty): it is in the page's address, where the overview's links put it too. */
@Component({
  selector: 'app-status-filter',
  imports: [ScNativeSelect, ScNativeSelectContainer, ScNativeSelectIcon, ScNativeSelectOption, SiChevronDownIcon],
  template: `
    <div scNativeSelectContainer>
      <select #select scNativeSelect aria-label="Status" (change)="show(select.value)">
        <option scNativeSelectOption value="">Any status</option>
        @for (one of statuses; track one) {
          <option scNativeSelectOption [value]="one" [selected]="one === status()">{{ one }}</option>
        }
      </select>
      <svg siChevronDownIcon scNativeSelectIcon></svg>
    </div>
  `,
})
export class StatusFilter {
  readonly status = input.required<string>();
  protected readonly statuses = JOB_STATUSES;
  private readonly router = inject(Router);

  protected show(status: string): void {
    void this.router.navigate([], { queryParams: { status: status || null } });
  }
}

/** Where a job is, why it failed, and running it again. */
@Component({
  selector: 'app-job-state',
  imports: [ScBadge, ScButton],
  template: `
    <div class="flex items-center gap-2">
      <span scBadge [variant]="look()">{{ job().status }}</span>
      <span class="text-sm text-muted-foreground">{{ job().attempts }} of {{ job().maxAttempts }} tries</span>
      @if (job().status === 'failed') {
        <button
          scButton
          size="sm"
          variant="outline"
          [attr.aria-label]="'Retry job ' + job().id"
          [disabled]="busy()"
          (click)="retry()"
        >
          Retry
        </button>
      }
    </div>
    @if (job().lastError; as error) {
      <p class="mt-1 max-w-md text-sm break-words whitespace-pre-wrap text-muted-foreground">{{ error }}</p>
    }
  `,
})
export class JobState {
  readonly job = input.required<Job>();
  readonly retried = output<void>();
  protected readonly busy = signal(false);
  protected readonly look = computed(() => {
    const { status } = this.job();
    return status === 'failed' ? 'destructive' : status === 'done' ? 'secondary' : 'outline';
  });
  private readonly toaster = inject(ScToaster);

  protected async retry(): Promise<void> {
    this.busy.set(true);
    try {
      await adminApi.retry(this.job());
      this.retried.emit();
    } catch (e) {
      this.toaster.show({ variant: 'error', title: (e as Error).message });
    } finally {
      this.busy.set(false);
    }
  }
}

/** All the failed ones again at once, after a mail server's outage for example. */
@Component({
  selector: 'app-retry-all',
  imports: [ConfirmDialog, ScButton],
  template: `
    <button scButton variant="outline" [disabled]="busy()" (click)="sure.set(true)">Retry all failed</button>
    <app-confirm-dialog
      heading="Retry all that failed?"
      confirm="Retry all"
      [description]="description()"
      [(open)]="sure"
      (confirmed)="retry()"
    />
  `,
})
export class RetryAll {
  readonly description = input.required<string>();
  readonly action = input.required<() => Promise<{ retried: number }>>();
  readonly done = output<void>();
  protected readonly sure = signal(false);
  protected readonly busy = signal(false);
  private readonly toaster = inject(ScToaster);

  protected async retry(): Promise<void> {
    this.busy.set(true);
    try {
      const { retried } = await this.action()();
      this.toaster.show({ variant: 'success', title: `${retried} ${retried === 1 ? 'runs' : 'run'} again` });
      this.done.emit();
    } catch (e) {
      this.toaster.show({ variant: 'error', title: (e as Error).message });
    } finally {
      this.busy.set(false);
    }
  }
}
