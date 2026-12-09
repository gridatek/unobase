import { Injectable } from '@angular/core';
import { Lexer, type Token, type Tokens } from 'marked';

import { DOC_FILES } from './doc-files';
import { type Doc, renderDoc, routeFor } from './markdown';

export interface NavItem {
  label: string;
  route: string;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

/** The README's part the site shows as "Quick start": from its heading up to the next ones' end, before "Documentation". */
function quickStart(readme: string): string {
  const start = readme.indexOf('\n## Quick start\n');
  const end = readme.indexOf('\n## Documentation\n');
  if (start < 0 || end < start) {
    throw new Error('README.md: the site\'s "Quick start" page needs its "## Quick start" and "## Documentation"');
  }
  return readme.slice(start + 1, end).replace('## Quick start', '# Quick start');
}

/** Every link of a list item, in order (a "Guides: a, b, c" item has several). */
function linksOf(tokens: Token[]): Tokens.Link[] {
  const links: Tokens.Link[] = [];
  for (const token of tokens) {
    if (token.type === 'link') links.push(token as Tokens.Link);
    else if ('tokens' in token && token.tokens) links.push(...linksOf(token.tokens));
  }
  return links;
}

/** The docs: each page rendered once, and the sidebar, from docs/README.md's sections. */
@Injectable({ providedIn: 'root' })
export class Docs {
  private readonly rendered = new Map<string, Promise<Doc>>();
  private navigation?: Promise<NavSection[]>;

  /** Every page of the docs, with its file. */
  readonly pages: { route: string; file: string }[] = Object.keys(DOC_FILES).map((file) => ({
    route: routeFor(file) as string,
    file,
  }));

  fileFor(route: string): string | undefined {
    return this.pages.find((page) => page.route === route)?.file;
  }

  /** A file of DOC_FILES, rendered (once). */
  load(file: string): Promise<Doc> {
    let doc = this.rendered.get(file);
    if (!doc) {
      doc = DOC_FILES[file]().then(({ default: source }) =>
        renderDoc(file, file === 'README.md' ? quickStart(source) : source),
      );
      this.rendered.set(file, doc);
    }
    return doc;
  }

  /** The sidebar: Overview and Quick start, then docs/README.md's sections and their links. */
  nav(): Promise<NavSection[]> {
    this.navigation ??= DOC_FILES['docs/README.md']().then(({ default: index }) => {
      const sections: NavSection[] = [
        {
          title: 'Start here',
          items: [
            { label: 'Overview', route: '/docs' },
            { label: 'Quick start', route: '/docs/quick-start' },
          ],
        },
      ];
      for (const token of Lexer.lex(index)) {
        if (token.type === 'heading' && token.depth === 2) {
          sections.push({ title: token.text, items: [] });
        } else if (token.type === 'list' && sections.length > 1) {
          for (const item of (token as Tokens.List).items) {
            for (const link of linksOf(item.tokens)) {
              const route = routeFor(['docs', ...link.href.split('#')[0].split('/')].join('/'));
              if (!route) continue;
              const label = link.text.replace(/`/g, '');
              sections[sections.length - 1].items.push({
                label: label.charAt(0).toUpperCase() + label.slice(1),
                route,
              });
            }
          }
        }
      }
      return sections;
    });
    return this.navigation;
  }
}
