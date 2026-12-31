import { httpResource } from '@angular/common/http';
import { computed, Injectable } from '@angular/core';

/** Who is logged in, as the server read it for this page. */
@Injectable({ providedIn: 'root' })
export class Session {
  readonly #session = httpResource<{ user: { id: string; name: string; roles: string[] } } | null>(() => '/api/auth/get-session');
  /** Undefined for a visitor. */
  readonly user = computed(() => (this.#session.hasValue() ? this.#session.value()?.user : undefined));
  readonly isAuthor = computed(() => !!this.user()?.roles.includes('author'));
  readonly isAdmin = computed(() => !!this.user()?.roles.includes('admin'));
}
