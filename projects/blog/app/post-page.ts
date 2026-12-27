import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, RESPONSE_INIT, signal } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';

import type { Post } from '../api/posts';
import { Session } from './session';

@Component({
  selector: 'app-post-page',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    p {
      white-space: pre-line;
    }
  `,
  template: `
    @if (post.hasValue()) {
      <article>
        <h1>{{ post.value().title }}</h1>
        <p>{{ post.value().body }}</p>
        @if (session.isAuthor() && post.value().author_id === session.user()?.id) {
          <footer>
            <a [routerLink]="['/posts', slug(), 'edit']">Edit</a>
            <button type="button" (click)="remove()">Delete</button>
            @if (problem()) {
              <p role="alert">{{ problem() }}</p>
            }
          </footer>
        }
      </article>
    } @else if (post.error()) {
      <p role="alert">{{ post.statusCode() === 404 ? 'There is no such post.' : 'The post can’t be read. Try again later.' }}</p>
    }
  `,
})
export class PostPage {
  /** From the address. */
  readonly slug = input.required<string>();
  protected readonly post = httpResource<Post>(() => `/api/posts/${encodeURIComponent(this.slug())}`);

  protected readonly session = inject(Session);
  protected readonly problem = signal('');
  readonly #router = inject(Router);

  constructor() {
    const title = inject(Title);
    const response = inject(RESPONSE_INIT); // null in the browser
    effect(() => {
      if (this.post.hasValue()) title.setTitle(this.post.value().title);
      else if (this.post.error() && response) response.status = this.post.statusCode() ?? 500;
    });
  }

  protected async remove() {
    if (!confirm('Delete this post?')) return;
    try {
      const { client } = await import('./clients');
      await client.delete(`/api/posts/${encodeURIComponent(this.slug())}`);
      await this.#router.navigate(['/']);
    } catch (error) {
      this.problem.set((error as Error).message);
    }
  }
}
