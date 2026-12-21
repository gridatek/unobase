import { DOCUMENT, Injectable, inject } from '@angular/core';
import { Meta } from '@angular/platform-browser';

const tagline = 'The PostgreSQL-first backend framework for Node.js';

/** The site, for search engines and link previews. */
export const SITE = {
  url: 'https://unobase.dev',
  name: 'Unobase',
  headline: tagline + '.',
  title: `Unobase — ${tagline}`,
  description:
    'Write SQL functions, get a typed API, and add authentication, storage, realtime and background jobs. Run everything inside your own application.',
};

export interface PageSeo {
  /** The page's path: /docs/auth/login-server. */
  path: string;
  /** Its title, as in the tab. */
  title: string;
  description: string;
  /** `article` for a doc; `website` otherwise. */
  type?: 'website' | 'article';
  /** Kept out of search results (the 404 page). */
  noindex?: boolean;
  /** Structured data (schema.org), one object per thing the page is. */
  jsonLd?: object[];
}

/**
 * A page's tags for search engines and link previews: the description, the canonical address, Open Graph and Twitter
 * (title, description, address, type; the image and the card are index.html's, the same for every page), robots and
 * JSON-LD. Set by each page, written into the prerendered HTML and kept in step while the app navigates.
 */
@Injectable({ providedIn: 'root' })
export class Seo {
  private readonly meta = inject(Meta);
  private readonly document = inject(DOCUMENT);

  set(page: PageSeo): void {
    const url = SITE.url + (page.path === '/' ? '/' : page.path);
    this.meta.updateTag({ name: 'description', content: page.description });
    this.meta.updateTag({ property: 'og:title', content: page.title });
    this.meta.updateTag({ property: 'og:description', content: page.description });
    this.meta.updateTag({ property: 'og:url', content: url });
    this.meta.updateTag({ property: 'og:type', content: page.type ?? 'website' });
    this.meta.updateTag({ name: 'twitter:title', content: page.title });
    this.meta.updateTag({ name: 'twitter:description', content: page.description });
    if (page.noindex) this.meta.updateTag({ name: 'robots', content: 'noindex' });
    else this.meta.removeTag('name="robots"');
    this.canonical(url);
    this.jsonLd(page.jsonLd ?? []);
  }

  private canonical(url: string): void {
    const head = this.document.head;
    let link = head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = this.document.createElement('link');
      link.setAttribute('rel', 'canonical');
      head.appendChild(link);
    }
    link.setAttribute('href', url);
  }

  private jsonLd(data: object[]): void {
    const head = this.document.head;
    let script = head.querySelector<HTMLScriptElement>('script#structured-data');
    if (!data.length) {
      script?.remove();
      return;
    }
    if (!script) {
      script = this.document.createElement('script');
      script.id = 'structured-data';
      script.setAttribute('type', 'application/ld+json');
      head.appendChild(script);
    }
    // In a <script>: "<" escaped, so no text of a page can close it.
    script.textContent = JSON.stringify(data.length === 1 ? data[0] : data).replace(/</g, '\\u003c');
  }
}
