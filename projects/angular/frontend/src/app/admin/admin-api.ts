import { linkedSignal, type Resource, type Signal } from '@angular/core';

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
  payload: { to: string; subject: string };
}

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
  ownerEmail: string;
}

const EMAIL = 'send_email';

export const adminApi = {
  overview: () => unobase.get<Overview>('/api/admin/overview'),
  jobs: (status: string) => unobase.get<Job[]>(`/api/admin/jobs?${new URLSearchParams({ status, exclude: EMAIL })}`),
  emails: (status: string) =>
    unobase.get<EmailJob[]>(`/api/admin/jobs?${new URLSearchParams({ status, kind: EMAIL })}`),
  retry: (job: Job) => unobase.post<void>(`/api/admin/jobs/${job.id}/retry`),
  schedules: () => unobase.get<Schedule[]>('/api/admin/schedules'),
  files: () => unobase.get<AnyFile[]>('/api/admin/files'),
};

/** A resource's value, kept while it loads the next one: the table stays when a filter changes. */
export function latest<T>(resource: Resource<T | undefined>): Signal<T | undefined> {
  return linkedSignal<T | undefined, T | undefined>({
    source: () => (resource.hasValue() ? resource.value() : undefined),
    computation: (value, previous) => value ?? previous?.value,
  });
}
