import { Injectable } from '@angular/core';

export interface User {
  id: string;
  email: string;
}

export interface Project {
  id: string;
  owner_id: string;
  name: string;
  created_at: string;
}

export interface StoredFile {
  id: string;
  name: string;
  size: number;
  contentType: string;
  createdAt: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Talks to the backend over HTTP, on the same origin (/auth, /rpc, /storage).
 * The session is an HttpOnly cookie set by the backend, so no token is handled here.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  me(): Promise<User | null> {
    return this.request<User>('GET', '/auth/me').catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    });
  }

  async signup(email: string, password: string): Promise<User> {
    return (await this.request<{ user: User }>('POST', '/auth/signup', { email, password })).user;
  }

  async login(email: string, password: string): Promise<User> {
    return (await this.request<{ user: User }>('POST', '/auth/login', { email, password })).user;
  }

  logout(): Promise<void> {
    return this.request<void>('POST', '/auth/logout');
  }

  /** Calls an exposed SQL function: POST /rpc/<name>. */
  rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.request<T>('POST', `/rpc/${name}`, args);
  }

  listFiles(): Promise<StoredFile[]> {
    return this.request<StoredFile[]>('GET', '/storage/files');
  }

  uploadFile(file: File): Promise<StoredFile> {
    const form = new FormData();
    form.append('file', file);
    return this.request<StoredFile>('POST', '/storage/files', form);
  }

  deleteFile(id: string): Promise<void> {
    return this.request<void>('DELETE', `/storage/files/${id}`);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init: RequestInit = { method, credentials: 'same-origin' };
    if (body instanceof FormData) {
      init.body = body;
    } else if (body !== undefined) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const response = await fetch(path, init);
    const text = await response.text();
    if (!response.ok) {
      let message = `Request failed (${response.status})`;
      try {
        message = (JSON.parse(text) as { message?: string }).message || message;
      } catch {
        // not JSON
      }
      throw new ApiError(response.status, message);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }
}
