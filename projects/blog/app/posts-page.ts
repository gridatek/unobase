import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { Post } from '../api/posts';

@Component({
  selector: 'app-posts-page',
  imports: [DatePipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Posts</h1>
    @if (posts.hasValue()) {
      <ul>
        @for (post of posts.value(); track post.slug) {
          <li>
            <a [routerLink]="['/posts', post.slug]">{{ post.title }}</a>
            <time [attr.datetime]="post.published_at">{{ post.published_at | date: 'longDate' : 'UTC' }}</time>
          </li>
        }
      </ul>
    } @else if (posts.error()) {
      <p role="alert">The posts can't be read. Try again later.</p>
    }
  `,
})
export class PostsPage {
  protected readonly posts = httpResource<Post[]>(() => '/api/posts');
}
