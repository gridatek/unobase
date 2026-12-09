import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';
import { SiArrowLeftIcon, SiArrowRightIcon, SiPencilIcon } from '@semantic-icons/lucide-icons';

import { GITHUB } from '../links';
import { SITE, Seo } from '../seo/seo';
import { type DocPageData, docTitle } from './docs-routes';

/**
 * A doc: its Markdown rendered (the repository's own files: trusted, their raw HTML shown as text), "on this page",
 * the pages before and after it, and a link to edit it on GitHub. Links to other docs stay in the app; code blocks
 * have a copy button.
 */
@Component({
  selector: 'app-doc-page',
  imports: [RouterLink, SiArrowLeftIcon, SiArrowRightIcon, SiPencilIcon],
  template: `
    <div class="flex gap-10">
      <div class="min-w-0 flex-1 py-10">
        <article class="doc typeset" [innerHTML]="html()" (click)="follow($event)"></article>

        <div class="mt-14 grid gap-4 border-t pt-8 sm:grid-cols-2">
          @if (page().previous; as previous) {
            <a [routerLink]="previous.route" class="flex flex-col gap-1 rounded-xl border p-4 hover:bg-muted/50">
              <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
                <svg siArrowLeftIcon class="size-3.5" aria-hidden="true"></svg> Previous
              </span>
              <span class="font-medium">{{ previous.label }}</span>
            </a>
          } @else {
            <span></span>
          }
          @if (page().next; as next) {
            <a
              [routerLink]="next.route"
              class="flex flex-col items-end gap-1 rounded-xl border p-4 text-end hover:bg-muted/50"
            >
              <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
                Next <svg siArrowRightIcon class="size-3.5" aria-hidden="true"></svg>
              </span>
              <span class="font-medium">{{ next.label }}</span>
            </a>
          }
        </div>
        <a
          [href]="editUrl()"
          class="mt-6 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <svg siPencilIcon class="size-3.5" aria-hidden="true"></svg> Edit this page on GitHub
        </a>
      </div>

      @if (sections().length) {
        <aside class="hidden w-52 shrink-0 xl:block">
          <nav aria-label="On this page" class="sticky top-0 max-h-screen overflow-y-auto py-10 text-sm">
            <p class="mb-3 font-medium">On this page</p>
            <ul class="m-0 flex list-none flex-col gap-2 p-0">
              @for (heading of sections(); track heading.id) {
                <li>
                  <a [routerLink]="[]" [fragment]="heading.id" class="text-muted-foreground hover:text-foreground">{{
                    heading.text
                  }}</a>
                </li>
              }
            </ul>
          </nav>
        </aside>
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocPage {
  readonly page = input.required<DocPageData>();

  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);

  protected readonly html = computed(() => this.sanitizer.bypassSecurityTrustHtml(this.page().doc.html));
  protected readonly sections = computed(() => this.page().doc.headings.filter((heading) => heading.depth === 2));
  protected readonly editUrl = computed(() => `${GITHUB}/edit/main/${this.page().doc.file}`);

  constructor() {
    const seo = inject(Seo);
    effect(() => {
      const { doc, description } = this.page();
      const title = docTitle(doc);
      const url = SITE.url + doc.route;
      seo.set({
        path: doc.route,
        title,
        description,
        type: doc.route === '/docs' ? 'website' : 'article',
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'TechArticle',
            headline: doc.title,
            description,
            url,
            inLanguage: 'en',
            isPartOf: { '@type': 'WebSite', name: SITE.name, url: SITE.url },
          },
          {
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Docs', item: `${SITE.url}/docs` },
              ...(doc.route === '/docs' ? [] : [{ '@type': 'ListItem', position: 2, name: doc.title, item: url }]),
            ],
          },
        ],
      });
    });
  }

  /** A click in the doc: a copy button copies its code; a link to the site navigates in the app. */
  protected follow(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    const copy = target.closest<HTMLButtonElement>('button[data-copy]');
    if (copy) {
      const code = copy.parentElement?.querySelector('pre')?.textContent ?? '';
      void navigator.clipboard.writeText(code).then(() => {
        copy.textContent = 'Copied';
        setTimeout(() => (copy.textContent = 'Copy'), 1500);
      });
      return;
    }
    const link = target.closest('a');
    const href = link?.getAttribute('href');
    if (
      !href?.startsWith('/') ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    void this.router.navigateByUrl(href);
  }
}
