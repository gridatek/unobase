import { linkedSignal, type Resource, type ResourceRef, type Signal, type WritableSignal } from '@angular/core';

import { unobase } from '../clients';

/** What Better Auth's admin endpoints don't have: Unobase's, at /api/admin (docs/features/admin.md). */
export interface Overview {
  users: { total: number; lastSevenDays: number };
  jobs: Record<JobStatus, number>;
  emails: Record<JobStatus, number>;
  files: { total: number; bytes: number };
  schedules: number;
}

export const JOB_STATUSES = ['failed', 'pending', 'running', 'done'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface Job {
  id: number;
  kind: string;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  createdAt: string;
  lastError: string | null;
}

/** A job of kind `send_email`: who gets it and its subject, never its text. */
export interface EmailJob extends Job {
  email: { to: string; subject: string };
}

/** The newest 100 of a list, or those from `before` on; `older` is the `before` of the next ones, if any. */
type Page<Name extends string, Row> = Record<Name, Row[]> & { older: string | null };
type Asked<Name extends string> = Record<Name, string>;

export interface Schedule {
  name: string;
  cron: string;
  kind: string;
  nextRunAt: string;
  lastRunAt: string | null;
}

export interface AnyFile {
  id: string;
  name: string;
  contentType: string;
  size: number;
  createdAt: string;
  ownerEmail: string | null;
}

const EMAIL = 'send_email';

/** A page with where it starts, for the buttons to the others: they go from the one shown, also when the next one fails. */
export const startingAt = async <T>(before: string, page: Promise<T>) => ({ ...(await page), before });

const query = (values: Record<string, string>) => `?${new URLSearchParams(values)}`;

/** `signal`: a resource's, so that the backend stops what the page no longer waits for. */
export const adminApi = {
  overview: (signal: AbortSignal) => unobase.get<Overview>('/api/admin/overview', { signal }),
  /** One role, given or taken away: the others stay, whoever gave them meanwhile. Those they have now. */
  setRole: (userId: string, role: string, granted: boolean) =>
    unobase.post<{ roles: string[] }>(`/api/admin/users/${userId}/roles`, { role, granted }),
  jobs: (asked: Asked<'status' | 'before'>, signal: AbortSignal) =>
    startingAt(asked.before, unobase.get<Page<'jobs', Job>>(`/api/admin/jobs${query({ ...asked, exclude: EMAIL })}`, { signal })),
  emails: (asked: Asked<'status' | 'to' | 'before'>, signal: AbortSignal) =>
    startingAt(asked.before, unobase.get<Page<'jobs', EmailJob>>(`/api/admin/jobs${query({ ...asked, kind: EMAIL })}`, { signal })),
  retry: (job: Job) => unobase.post<void>(`/api/admin/jobs/${job.id}/retry`),
  retryJobs: () => unobase.post<{ retried: number }>(`/api/admin/jobs/retry${query({ exclude: EMAIL })}`),
  retryEmails: (to: string) =>
    unobase.post<{ retried: number }>(`/api/admin/jobs/retry${query({ kind: EMAIL, to })}`),
  schedules: (signal: AbortSignal) => unobase.get<Schedule[]>('/api/admin/schedules', { signal }),
  files: (asked: Asked<'owner' | 'before'>, signal: AbortSignal) =>
    startingAt(asked.before, unobase.get<Page<'files', AnyFile>>(`/api/admin/files${query(asked)}`, { signal })),
};

/** After a change to a row: reads the page shown again, not one that was asked for and failed. */
export function reloadShown(
  list: Pick<ResourceRef<unknown>, 'status' | 'reload'>,
  shown: { before: string } | undefined,
  before: WritableSignal<string>,
): void {
  if (list.status() === 'error') before.set(shown?.before ?? '');
  list.reload();
}

/** A resource's value, kept while it loads the next one: the table stays when a filter changes. */
export function latest<T>(resource: Resource<T | undefined>): Signal<T | undefined> {
  return linkedSignal<T | undefined, T | undefined>({
    source: () => (resource.hasValue() ? resource.value() : undefined),
    computation: (value, previous) => value ?? previous?.value,
  });
}
