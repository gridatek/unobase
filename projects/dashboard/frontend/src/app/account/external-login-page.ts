import { Component, inject, input, type OnInit, signal } from '@angular/core';
import { ScButton, ScCard, ScCardBody, ScCardDescription, ScCardHeader, ScCardTitle } from '@semantic-components/ui';

import { unobase } from '../clients';
import { environment } from '../environment';
import { Problem } from '../layout/problem';
import { Session } from '../session';

/**
 * External mode's login (docs/auth/external-auth.md): the browser leaves at once for the login server, which sends it
 * back logged in, without asking who is logged in there already. The button is for a login that didn't work: tried
 * again by itself, it could go round forever.
 */
@Component({
  selector: 'app-external-login-page',
  imports: [Problem, ScButton, ScCard, ScCardBody, ScCardDescription, ScCardHeader, ScCardTitle],
  template: `
    <div scCard>
      <div scCardHeader>
        <h1 scCardTitle>Log in</h1>
        <p scCardDescription>With your company account, for the admins of {{ environment.name }}</p>
      </div>
      <div scCardBody class="flex flex-col gap-4">
        <app-problem [text]="problem()" />
        <button scButton (click)="logIn()">Log in</button>
      </div>
    </div>
  `,
})
export class ExternalLoginPage implements OnInit {
  /** From the address: the page that asked for a login (session.ts). */
  readonly returnTo = input<string>();
  protected readonly environment = environment;
  protected readonly problem = signal('');
  private readonly session = inject(Session);

  async ngOnInit(): Promise<void> {
    this.problem.set((await unobase.external!.loginError())?.message ?? this.session.problem());
    if (!this.problem()) await this.logIn();
  }

  protected async logIn(): Promise<void> {
    this.problem.set('');
    try {
      await unobase.external!.login({ redirect: this.returnTo() ?? '/' });
    } catch (e) {
      this.problem.set((e as Error).message);
    }
  }
}
