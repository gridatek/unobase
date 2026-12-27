import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router } from '@angular/router';

import type { Post } from '../api/posts';
import { Form, type Written } from './form';
import { Session } from './session';

/** At /posts/:slug/edit, the post to change; at /write, a new one. */
@Component({
  selector: 'app-write-page',
  imports: [Form],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let old = post.hasValue() ? post.value() : undefined;
    <h1>{{ slug() ? 'Edit' : 'Write' }}</h1>
    @if (!session.isAuthor()) {
      <p role="alert">Only authors write here.</p>
    } @else if (post.error()) {
      <p role="alert">There is no such post.</p>
    } @else if (old && old.author_id !== session.user()?.id) {
      <p role="alert">This post is someone else’s.</p>
    } @else if (old || !slug()) {
      <app-form [button]="old ? 'Save' : 'Publish'" [send]="save">
        <label>Title <input name="title" [value]="old?.title ?? ''" required /></label>
        <label>Text <textarea name="body" rows="10" [value]="old?.body ?? ''" required></textarea></label>
      </app-form>
    }
  `,
})
export class WritePage {
  /** From the address. */
  readonly slug = input<string>();
  protected readonly session = inject(Session);
  protected readonly post = httpResource<Post>(() => (this.slug() ? this.#address() : undefined));
  readonly #router = inject(Router);

  protected readonly save = async ({ title, body }: Written) => {
    const { client } = await import('./clients');
    const { slug } = this.slug()
      ? await client.put<Post>(this.#address(), { title, body })
      : await client.post<Post>('/api/posts', { title, body });
    await this.#router.navigate(['/posts', slug]);
  };

  #address(): string {
    return `/api/posts/${encodeURIComponent(this.slug()!)}`;
  }
}
