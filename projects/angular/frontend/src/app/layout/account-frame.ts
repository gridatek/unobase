import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/** The pages before the login: one card, centred. */
@Component({
  selector: 'app-account-frame',
  imports: [RouterOutlet],
  template: `
    <main class="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-4">
      <p class="text-lg font-semibold">Unobase with Angular</p>
      <div class="w-full max-w-md"><router-outlet /></div>
    </main>
  `,
})
export class AccountFrame {}
