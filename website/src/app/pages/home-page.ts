import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ScLink } from '@semantic-components/ui';

@Component({
  selector: 'app-home-page',
  imports: [ScLink],
  template: `
    <main class="mx-auto flex min-h-dvh max-w-3xl flex-col items-center justify-center gap-8 px-6 text-center">
      <img src="logo.svg" width="96" height="96" alt="" />
      <h1 class="text-5xl font-semibold tracking-tight">Unobase</h1>
      <p class="text-muted-foreground text-lg">
        Build apps faster on PostgreSQL. Write your business logic as SQL functions and Unobase serves them as an API,
        with users, files, realtime, background jobs and email already there.
      </p>
      <div class="flex flex-wrap justify-center gap-3">
        <a scLink variant="button" size="lg" href="https://github.com/klagrida/unobase#quick-start">Get started</a>
        <a scLink variant="outline" size="lg" href="https://github.com/klagrida/unobase">GitHub</a>
      </div>
    </main>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {}
