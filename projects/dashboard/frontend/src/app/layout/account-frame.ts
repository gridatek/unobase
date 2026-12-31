import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { project } from '../environments';

/** The pages before the login: one card, centred. */
@Component({
  selector: 'app-account-frame',
  imports: [RouterOutlet],
  template: `
    <main class="flex min-h-[calc(100svh-2rem)] flex-col items-center justify-center gap-6 bg-muted p-4">
      <p class="text-lg font-semibold">{{ project }}</p>
      <div class="w-full max-w-md"><router-outlet /></div>
    </main>
  `,
})
export class AccountFrame {
  protected readonly project = project;
}
