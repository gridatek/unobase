import { afterNextRender, ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import type { Post } from '../api/posts';
import { Session } from './session';

@Component({
  selector: 'app-write-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Write</h1>
    @if (session.isAuthor()) {
      <form (submit)="publish($event)">
        <label>Title <input name="title" required /></label>
        <label>Text <textarea name="body" rows="10" required></textarea></label>
        <button [disabled]="busy()">Publish</button>
        @if (problem()) {
          <p role="alert">{{ problem() }}</p>
        }
      </form>
    } @else {
      <p role="alert">Only authors write here.</p>
    }
  `,
})
export class WritePage {
  protected readonly session = inject(Session);
  readonly #router = inject(Router);
  /** Until the browser has taken over the page, then while the post is sent. */
  protected readonly busy = signal(true);
  protected readonly problem = signal('');

  constructor() {
    afterNextRender(() => this.busy.set(false));
  }

  protected async publish(event: Event) {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    this.busy.set(true);
    try {
      const { client } = await import('./clients');
      const post = await client.post<Post>('/api/posts', { title: form.get('title'), body: form.get('body') });
      await this.#router.navigate(['/posts', post.slug]);
    } catch (error) {
      this.problem.set((error as Error).message);
      this.busy.set(false);
    }
  }
}
