import { Injectable } from '@angular/core';

/**
 * The admin API (docs/admin.md): the admin backend's, or a project backend's with the admin piece. In development the
 * dev server forwards /admin and /auth to it (proxy.conf.mjs).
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
  email_verified: boolean;
  two_factor_enabled: boolean;
  created_at: string;
  external: boolean;
  last_seen_at: string | null;
  roles: Role[];
}

export type JobStatus = keyof Counts;

export interface Job {
  id: number;
  kind: string;
  status: JobStatus;
  run_as: 'user' | 'anon' | 'system';
  user_email: string | null;
  attempts: number;
  max_attempts: number;
  run_at: string;
  created_at: string;
  finished_at: string | null;
  last_error: string | null;
  /** An email's recipient and subject only (not its body). */
  payload: Record<string, unknown>;
}

export interface Schedule {
  name: string;
  cron: string;
  kind: string;
  payload: unknown;
  next_run_at: string;
  last_run_at: string | null;
}

export interface StoredFile {
  id: string;
  name: string;
  content_type: string;
  size: number;
  created_at: string;
  owner_email: string;
}

export interface JobFilter {
  status?: JobStatus | '';
  kind?: string;
  exclude?: string;
}

/** An answer of the admin API other than 2xx: 401, log in; 403, the account lacks the admin role. */
export class AdminError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The admin API, on this app's origin (the dev server's proxy, or the same host): the session cookie of the login goes
 * with every call. In dev mode, from this machine, no login is needed.
 */
@Injectable({ providedIn: 'root' })
export class AdminApi {
  overview(): Promise<Overview> {
    return this.call('/admin/overview');
  }

  users(search = ''): Promise<User[]> {
    return this.call(`/admin/users?${new URLSearchParams({ search })}`);
  }

  setRole(user: User, role: string, app: string | null, granted: boolean): Promise<void> {
    return this.call(`/admin/users/${user.id}/roles`, { method: 'POST', body: { role, app, granted } });
  }

  jobs(filter: JobFilter): Promise<Job[]> {
    const query = Object.fromEntries(Object.entries(filter).filter(([, value]) => value)) as Record<string, string>;
    return this.call(`/admin/jobs?${new URLSearchParams(query)}`);
  }

  retry(job: Job): Promise<void> {
    return this.call(`/admin/jobs/${job.id}/retry`, { method: 'POST' });
  }

  schedules(): Promise<Schedule[]> {
    return this.call('/admin/schedules');
  }

  files(): Promise<StoredFile[]> {
    return this.call('/admin/files');
  }

  private async call<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
    const response = await fetch(path, {
      method: options.method ?? 'GET',
      headers: options.body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      throw new AdminError(response.status, body.message ?? `${response.status} ${response.statusText}`);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }
}

/** A date for a person, or a dash. */
export function when(value: string | null): string {
  return value ? new Date(value).toLocaleString() : '—';
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1048576) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1048576).toFixed(1)} MB`;
}
