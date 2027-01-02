import { DatePipe } from '@angular/common';
import { Component, inject, resource, signal } from '@angular/core';
import { ScBadge, ScButton } from '@semantic-components/ui';

import { answered, authClient, refusal } from '../clients';
import { Problem } from '../layout/problem';
import { Session } from '../session';
import { Section } from './section';

@Component({
  selector: 'app-sessions',
  imports: [DatePipe, Problem, ScBadge, ScButton, Section],
  template: `
    <app-section name="Where you are logged in" description="Log out a device you lost, or don't know.">
      @if (sessions.hasValue()) {
        <ul class="flex flex-col gap-3">
          @for (one of sessions.value(); track one.id) {
            <li class="flex items-center justify-between gap-2 text-sm">
              <div class="min-w-0">
                <p>Since {{ one.createdAt | date: 'medium' }}</p>
                <p class="truncate text-muted-foreground">{{ one.userAgent }}</p>
              </div>
              @if (one.token === session.token()) {
                <span scBadge variant="secondary">This device</span>
              } @else {
                <button scButton size="sm" variant="outline" (click)="end(one.token)">Log out there</button>
              }
            </li>
          }
        </ul>
      }
      <app-problem [text]="problem() || sessions.error()?.message" />
    </app-section>
  `,
})
export class Sessions {
  protected readonly session = inject(Session);
  protected readonly problem = signal('');
  /** Read again when this device's session changes: a new password, two-factor turned on. */
  protected readonly sessions = resource({
    params: () => this.session.token(),
    loader: async () => answered(await authClient.listSessions()),
  });

  protected async end(token: string): Promise<void> {
    this.problem.set(refusal(await authClient.revokeSession({ token })));
    if (!this.problem()) this.sessions.reload();
  }
}
