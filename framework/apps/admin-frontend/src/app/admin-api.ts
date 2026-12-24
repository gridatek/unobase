import { inject, Injectable } from '@angular/core';

import { Api } from './api';

/**
 * The admin API (docs/features/admin.md): the admin backend's, or a project backend's with the admin feature, at the backend of
 * config.json. In development the dev server forwards /admin and /api/auth to it (proxy.conf.mjs).
 */
export interface Overview {
  project: string;
  framework: { version: string; migration: string | null };
  projectMigration: string | null;
  users: { total: number; lastSevenDays: number };
  jobs: Counts;
  emails: Counts;
  files: { total: number; bytes: number };
  schedules: number;
}

export interface Counts {
  pending: number;
  running: number;
  done: number;
  failed: number;
}

export interface Role {
  role: string;
  app: string | null;
}

export interface User {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  createdAt: string;
  external: boolean;
  lastSeenAt: string | null;
  banned: boolean;
  banReason: string | null;
  banExpires: string | null;
  roles: Role[];
}

export type JobStatus = keyof Counts;

export interface Job {
  id: number;
  kind: string;
  status: JobStatus;
  runAs: 'user' | 'anonymous' | 'system';
  userEmail: string | null;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  createdAt: string;
  finishedAt: string | null;
  lastError: string | null;
  /** An email's recipient and subject only (not its body). */
  payload: Record<string, unknown>;
}

export interface Schedule {
  name: string;
  cron: string;
  kind: string;
  payload: unknown;
  nextRunAt: string;
  lastRunAt: string | null;
}

export interface StoredFile {
  id: string;
  name: string;
  contentType: string;
  size: number;
  createdAt: string;
  ownerEmail: string;
}

export interface JobFilter {
  status?: JobStatus | '';
  kind?: string;
  exclude?: string;
}

/**
 * The admin API, through the app's client: with the session cookie, or the login server's token in external mode. An
 * error is an UnobaseError: 401, log in; 403, the account lacks the admin role. In dev mode, from this machine, no login
 * is needed.
 */
@Injectable({ providedIn: 'root' })
export class AdminApi {
  private readonly client = inject(Api).client;

  overview(): Promise<Overview> {
    return this.call('/admin/api/overview');
  }

  users(search = ''): Promise<User[]> {
    return this.call(`/admin/api/users?${new URLSearchParams({ search })}`);
  }

  setRole(user: User, role: string, app: string | null, granted: boolean): Promise<void> {
    return this.call(`/admin/api/users/${user.id}/roles`, { method: 'POST', body: { role, app, granted } });
  }

  jobs(filter: JobFilter): Promise<Job[]> {
    const query = Object.fromEntries(Object.entries(filter).filter(([, value]) => value)) as Record<string, string>;
    return this.call(`/admin/api/jobs?${new URLSearchParams(query)}`);
  }

  retry(job: Job): Promise<void> {
    return this.call(`/admin/api/jobs/${job.id}/retry`, { method: 'POST' });
  }

  schedules(): Promise<Schedule[]> {
    return this.call('/admin/api/schedules');
  }

  files(): Promise<StoredFile[]> {
    return this.call('/admin/api/files');
  }

  private call<T>(path: string, options: { method?: 'GET' | 'POST'; body?: object } = {}): Promise<T> {
    return options.method === 'POST' ? this.client.post<T>(path, options.body) : this.client.get<T>(path);
  }
}

/** A date for a person, or a dash. */
export function when(value: string | Date | null): string {
  return value ? new Date(value).toLocaleString() : '—';
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1048576) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1048576).toFixed(1)} MB`;
}
