import { Component, inject, signal } from '@angular/core';
import { form, FormField, FormRoot, required } from '@angular/forms/signals';
import { ScButton, ScField, ScFieldErrors, ScFieldGroup, ScInput, ScLabel, ScToaster } from '@semantic-components/ui';

import { authClient, refusal } from '../clients';
import { Problem } from '../layout/problem';
import { Session } from '../session';
import { Section } from './section';

@Component({
  selector: 'app-profile',
  imports: [FormField, FormRoot, Problem, ScButton, ScField, ScFieldErrors, ScFieldGroup, ScInput, ScLabel, Section],
  template: `
    <app-section name="Profile" description="How the app calls you.">
      <form [formRoot]="profile">
        <div scFieldGroup>
          <div scField>
            <label scLabel>Name</label>
            <input scInput autocomplete="name" [formField]="profile.name" />
            <div scFieldErrors></div>
          </div>
          <app-problem [text]="problem()" />
          <button scButton type="submit" class="self-start" [disabled]="profile().submitting()">Save</button>
        </div>
      </form>
    </app-section>
  `,
})
export class Profile {
  protected readonly problem = signal('');
  private readonly session = inject(Session);
  private readonly toaster = inject(ScToaster);
  protected readonly profile = form(
    signal({ name: this.session.user()!.name }),
    (path) => required(path.name, { message: 'Your name is needed' }),
    {
      submission: {
        action: async (field) => {
          this.problem.set(refusal(await authClient.updateUser(field().value())));
          if (this.problem()) return;
          await this.session.load();
          this.toaster.show({ variant: 'success', title: 'Your name is saved' });
        },
      },
    },
  );
}
