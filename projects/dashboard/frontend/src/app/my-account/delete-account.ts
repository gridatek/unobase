import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { ScToaster } from '@semantic-components/ui';

import { authClient, refusal } from '../clients';
import { Session } from '../session';
import { PasswordDialog } from './password-dialog';
import { Section } from './section';

@Component({
  selector: 'app-delete-account',
  imports: [PasswordDialog, Section],
  template: `
    <app-section name="Delete the account" description="With what is yours in the project. This can't be undone.">
      <app-password-dialog
        class="self-start"
        label="Delete my account"
        heading="Delete your account?"
        description="What is yours in the project goes with it. This can't be undone."
        confirm="Delete"
        variant="destructive"
        [action]="remove"
      />
    </app-section>
  `,
})
export class DeleteAccount {
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly toaster = inject(ScToaster);

  protected readonly remove = async (password: string): Promise<string> => {
    const problem = refusal(await authClient.deleteUser({ password }));
    if (problem) return problem;
    this.toaster.show({ variant: 'success', title: 'Your account is deleted' });
    await this.session.load();
    await this.router.navigateByUrl('/login');
    return '';
  };
}
