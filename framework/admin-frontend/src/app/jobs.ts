import { Component, effect, inject, input, signal } from '@angular/core';

import { AdminApi, Job, JobStatus, Schedule, when } from './admin-api';

/** The jobs and their schedules, or the emails (the jobs of kind send_email); retrying a failed one. */
@Component({
  selector: 'app-jobs',
  template: `
    <div class="toolbar">
      <select [value]="status()" (change)="status.set($any($event.target).value)">
        <option value="">any status</option>
        @for (s of statuses; track s) {
          <option [value]="s">{{ s }}</option>
        }
      </select>
      @if (!emails()) {
        <input
          type="search"
          placeholder="Kind"
          size="16"
          [value]="kind()"
          (change)="kind.set($any($event.target).value)"
        />
      }
    </div>
    @if (message(); as m) {
      <p [class.bad]="m.bad">{{ m.text }}</p>
    }
    @if (jobs().length === 0) {
      <p class="muted">Nothing here.</p>
    } @else {
      <table>
        <thead>
          <tr>
            <th>#</th>
            @if (emails()) {
              <th>To</th>
              <th>Subject</th>
            } @else {
              <th>Kind</th>
            }
            <th>Status</th>
            @if (!emails()) {
              <th>Runs as</th>
            }
            <th>Attempts</th>
            <th>{{ emails() ? 'Created' : 'Run at' }}</th>
            <th>Error</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          @for (job of jobs(); track job.id) {
            <tr>
              <td>{{ job.id }}</td>
              @if (emails()) {
                <td>{{ job.payload['to'] }}</td>
                <td>{{ job.payload['subject'] }}</td>
              } @else {
                <td>
                  <code>{{ job.kind }}</code>
                </td>
              }
              <td
                [class.bad]="job.status === 'failed'"
                [class.good]="job.status === 'done'"
                [class.warn]="job.status === 'pending'"
              >
                {{ job.status }}
              </td>
              @if (!emails()) {
                <td>{{ job.run_as === 'user' ? (job.user_email ?? 'user') : job.run_as }}</td>
              }
              <td>{{ job.attempts }} / {{ job.max_attempts }}</td>
              <td>{{ when(emails() ? job.created_at : job.run_at) }}</td>
              <td class="error-text">{{ job.last_error }}</td>
              <td>
                @if (job.status === 'failed') {
                  <button class="action" (click)="retry(job)">Retry</button>
                }
              </td>
            </tr>
          }
        </tbody>
      </table>
    }
    @if (!emails()) {
      <h3>Schedules</h3>
      @if (schedules().length === 0) {
        <p class="muted">No schedules.</p>
      } @else {
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Cron (UTC)</th>
              <th>Kind</th>
              <th>Next run</th>
              <th>Last run</th>
            </tr>
          </thead>
          <tbody>
            @for (s of schedules(); track s.name) {
              <tr>
                <td>{{ s.name }}</td>
                <td>
                  <code>{{ s.cron }}</code>
                </td>
                <td>
                  <code>{{ s.kind }}</code>
                </td>
                <td>{{ when(s.next_run_at) }}</td>
                <td>{{ when(s.last_run_at) }}</td>
              </tr>
            }
          </tbody>
        </table>
      }
    }
  `,
})
export class JobsPage {
  private readonly api = inject(AdminApi);
  /** From the route's data: the emails, or the other jobs. */
  readonly emails = input(false);
  protected readonly statuses: JobStatus[] = ['failed', 'pending', 'running', 'done'];
  protected readonly status = signal<JobStatus | ''>('');
  protected readonly kind = signal('');
  protected readonly jobs = signal<Job[]>([]);
  protected readonly schedules = signal<Schedule[]>([]);
  protected readonly message = signal<{ text: string; bad: boolean } | null>(null);
  protected readonly when = when;

  constructor() {
    // Again when the filters change.
    effect(() => {
      this.emails();
      this.status();
      this.kind();
      void this.load();
    });
  }

  protected async retry(job: Job): Promise<void> {
    try {
      await this.api.retry(job);
      this.message.set({ text: `${this.emails() ? 'Email' : 'Job'} ${job.id} will run again`, bad: false });
      await this.load();
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }

  private async load(): Promise<void> {
    try {
      // The Jobs page leaves the emails out: they have their own.
      const emails = this.emails();
      this.jobs.set(
        await this.api.jobs(
          emails
            ? { status: this.status(), kind: 'send_email' }
            : { status: this.status(), kind: this.kind(), exclude: 'send_email' },
        ),
      );
      if (!emails) this.schedules.set(await this.api.schedules());
    } catch (e) {
      this.message.set({ text: (e as Error).message, bad: true });
    }
  }
}
