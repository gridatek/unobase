import { Injectable } from '@angular/core';
import { Lexer, Parser, type Token, type Tokens } from 'marked';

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

/** A list item's text, without its Markdown. */
function plain(tokens: Token[]): string {
  const parser = new Parser();
  const text = tokens.map((token) =>
    'tokens' in token && token.tokens ? parser.parseInline(token.tokens, parser.textRenderer) : token.raw,
  );
  return text.join(' ').replace(/\s+/g, ' ').trim();
}

/** The docs: each page rendered once, and the sidebar, from docs/README.md's sections. */
@Injectable({ providedIn: 'root' })
export class Docs {
  private readonly rendered = new Map<string, Promise<Doc>>();
  private navigation?: Promise<NavSection[]>;
  /** What each doc is, from docs/README.md: its line's text after the dash (the pages it lists alone on a line). */
  private readonly summaries = new Map<string, string>();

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

  /** What a page is, in a sentence, from docs/README.md; undefined for a page it doesn't list alone on a line. */
  async summary(route: string): Promise<string | undefined> {
    await this.nav();
    return this.summaries.get(route);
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
            const links = linksOf(item.tokens);
            const text = plain(item.tokens);
            const dash = text.indexOf(' — ');
            if (links.length === 1 && dash > 0) {
              const summary = text.slice(dash + ' — '.length).trim();
              const route = routeFor(['docs', ...links[0].href.split('#')[0].split('/')].join('/'));
              // Capitalised, unless it starts with code (`unobase.yaml`, `npx unobase admin`).
              const code = item.text
                .slice(item.text.indexOf(' — ') + ' — '.length)
                .trimStart()
                .startsWith('`');
              if (route) this.summaries.set(route, code ? summary : summary.charAt(0).toUpperCase() + summary.slice(1));
            }
            for (const link of links) {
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
