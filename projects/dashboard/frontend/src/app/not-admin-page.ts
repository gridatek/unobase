import { Component, inject } from '@angular/core';

import { environment } from './environments';
import { Session } from './session';

/** Logged in, without the role: each environment has its own admins. */
@Component({
  selector: 'app-not-admin-page',
  template: `
    <h1 class="text-2xl font-semibold tracking-tight">{{ session.user()?.email }} isn't an admin of {{ environment.name }}</h1>
    <p class="text-muted-foreground">These pages are for its admins: one of them can make you an admin too.</p>
  `,
  host: { class: 'contents' },
})
export class NotAdminPage {
  protected readonly session = inject(Session);
  protected readonly environment = environment;
}
