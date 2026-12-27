import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, RESPONSE_INIT } from '@angular/core';
import { Title } from '@angular/platform-browser';

import type { Post } from '../api/posts';

@Component({
  selector: 'app-post-page',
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

  constructor() {
    const title = inject(Title);
    const response = inject(RESPONSE_INIT); // null in the browser
    effect(() => {
      if (this.post.hasValue()) title.setTitle(this.post.value().title);
      else if (this.post.error() && response) response.status = this.post.statusCode() ?? 500;
    });
  }
}
