import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import json from 'highlight.js/lib/languages/json';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { Marked, Renderer, type Token, type Tokens } from 'marked';

import { GITHUB } from '../links';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('yaml', yaml);

/** A code block's language, as the docs write it, to highlight.js's name; others (text…) are not highlighted. */
const LANGUAGES: Record<string, string> = {
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  json: 'json',
  jsonc: 'json',
  sql: 'sql',
  ts: 'typescript',
  tsx: 'typescript',
  typescript: 'typescript',
  js: 'typescript',
  html: 'xml',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
};

export interface Heading {
  id: string;
  text: string;
  depth: number;
}

/** A Markdown file, rendered: what a doc page shows. */
export interface Doc {
  /** Its path in the repository: docs/auth/login-server.md. */
  file: string;
  /** Its page on the site: /docs/auth/login-server. */
  route: string;
  /** Its first heading, as text. */
  title: string;
  /** Its first paragraph, as text, shortened: the page's description. */
  description: string;
  html: string;
  /** The headings under the title (## and ###), for "on this page". */
  headings: Heading[];
  /** Every heading's id, which a #fragment can name. */
  anchors: string[];
  /** Every link to a page of the site (a route, maybe with #fragment): the build checks they all lead somewhere. */
  links: string[];
}

/** The page of a Markdown file of the repository, or null when the site has none (a file outside docs/). */
export function routeFor(file: string): string | null {
  if (file === 'README.md') return '/docs/quick-start';
  if (!file.startsWith('docs/') || !file.endsWith('.md')) return null;
  const path = file.slice('docs/'.length, -'.md'.length);
  if (path === 'README') return '/docs';
  return `/docs/${path.replace(/\/README$/, '')}`;
}

/** A heading's id, as GitHub makes it, so the docs' #links work on both: lower case, punctuation out, spaces to -. */
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A path relative to a file of the repository (`../auth/x.md` from docs/deploy/y.md), as a path from its root. */
function resolvePath(fromFile: string, relative: string): string {
  const parts = fromFile.split('/').slice(0, -1);
  for (const part of relative.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/');
}

/** A link of a doc, for the site: other docs to their page, the repository's other files to GitHub. */
function resolveLink(file: string, route: string, href: string): { href: string; internal: boolean } {
  if (/^[a-z]+:/i.test(href)) return { href, internal: false };
  if (href.startsWith('#')) return { href: route + href, internal: true };
  const [path, fragment] = href.split('#');
  const target = resolvePath(file, path);
  const page = routeFor(target);
  if (page) return { href: page + (fragment ? `#${fragment}` : ''), internal: true };
  return { href: `${GITHUB}/blob/main/${target}${fragment ? `#${fragment}` : ''}`, internal: false };
}

/** A text cut at a word to at most `max` characters, … at the end. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, text.lastIndexOf(' ', max - 1))}…`;
}

/** Renders a Markdown file of the repository (`file`, its path from the root) for its page. */
export function renderDoc(file: string, source: string): Doc {
  const route = routeFor(file);
  if (!route) throw new Error(`No page for ${file}`);
  let title = '';
  const headings: Heading[] = [];
  const anchors: string[] = [];
  const links: string[] = [];
  const ids = new Map<string, number>();

  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }: Tokens.Heading): string {
        const text = this.parser.parseInline(tokens, this.parser.textRenderer);
        const inner = this.parser.parseInline(tokens);
        if (depth === 1 && !title) {
          title = text;
          return `<h1>${inner}</h1>\n`;
        }
        const base = slug(text);
        const seen = ids.get(base) ?? 0;
        ids.set(base, seen + 1);
        const id = seen ? `${base}-${seen}` : base;
        anchors.push(id);
        if (depth === 2 || depth === 3) headings.push({ id, text, depth });
        return (
          `<h${depth} id="${id}">${inner}` +
          `<a class="heading-anchor" href="${route}#${id}" aria-label="Link to this section">#</a></h${depth}>\n`
        );
      },
      link({ href, title: linkTitle, tokens }: Tokens.Link): string {
        const link = resolveLink(file, route, href);
        if (link.internal) links.push(link.href);
        const titleAttr = linkTitle ? ` title="${escapeHtml(linkTitle)}"` : '';
        return `<a href="${escapeHtml(link.href)}"${titleAttr}>${this.parser.parseInline(tokens)}</a>`;
      },
      code({ text, lang }: Tokens.Code): string {
        const language = LANGUAGES[(lang ?? '').trim().toLowerCase()];
        const code = language ? hljs.highlight(text, { language }).value : escapeHtml(text);
        return (
          `<div class="code-block"><button type="button" class="copy" data-copy aria-label="Copy the code">Copy</button>` +
          `<pre><code${language ? ` class="language-${language}"` : ''}>${code}</code></pre></div>\n`
        );
      },
      // Text the docs write between < and > (`<name>`, `<project>`) is shown, not taken for HTML; comments (a
      // generated table's markers) are left out.
      html({ text }: Tokens.HTML | Tokens.Tag): string {
        return text.trim().startsWith('<!--') ? '' : escapeHtml(text);
      },
      table(token: Tokens.Table): string {
        return `<div class="typeset-scroll">${Renderer.prototype.table.call(this, token)}</div>\n`;
      },
    },
  });

  const tokens = marked.lexer(source);
  const html = marked.parser(tokens);
  const parser = new marked.Parser();
  const plain = (inline: Token[]) => parser.parseInline(inline, parser.textRenderer).replace(/\s+/g, ' ').trim();
  // The first paragraph that says what the page is: not a "See also: …" line of links.
  const intro = tokens
    .filter((t): t is Tokens.Paragraph => t.type === 'paragraph')
    .map((t) => plain(t.tokens))
    .find((text) => !text.startsWith('See also'));
  const description = intro ? shorten(intro, 160) : '';
  return { file, route, title, description, html, headings, anchors, links };
}
