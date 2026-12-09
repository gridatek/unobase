import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { DOC_FILES } from './doc-files';
import { Docs } from './docs';

/** docs/'s Markdown files, by their path from the repository's root. */
function markdownFiles(dir: string, prefix: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? markdownFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
      : entry.name.endsWith('.md')
        ? [`${prefix}${entry.name}`]
        : [],
  );
}

let checked: Promise<void> | undefined;

/**
 * Fails the build when the site would miss a doc or a link of a doc would lead nowhere: every Markdown file of docs/
 * in DOC_FILES and in docs/README.md's sections (the sidebar), every link to a doc to an existing page and heading.
 * Run while prerendering (Node, the build run from the repository's root), once.
 */
export function checkDocs(docs: Docs): Promise<void> {
  checked ??= (async () => {
    const problems: string[] = [];
    const onDisk = markdownFiles(join(process.cwd(), 'docs'), 'docs/');
    const listed = Object.keys(DOC_FILES).filter((file) => file !== 'README.md');
    for (const file of onDisk.filter((f) => !listed.includes(f))) {
      problems.push(`${file}: not in website/src/app/docs/doc-files.ts`);
    }
    for (const file of listed.filter((f) => !onDisk.includes(f))) {
      problems.push(`${file}: in website/src/app/docs/doc-files.ts, but not in docs/`);
    }

    const inSidebar = new Set((await docs.nav()).flatMap((section) => section.items.map((item) => item.route)));
    for (const page of docs.pages.filter((p) => !inSidebar.has(p.route))) {
      problems.push(`${page.file}: not linked from docs/README.md's sections (the site's sidebar)`);
    }

    const rendered = await Promise.all(docs.pages.map((page) => docs.load(page.file)));
    const byRoute = new Map(rendered.map((doc) => [doc.route, doc]));
    for (const doc of rendered) {
      for (const link of doc.links) {
        const [route, fragment] = link.split('#');
        const target = byRoute.get(route);
        if (!target) problems.push(`${doc.file}: the link to ${link} leads to no page`);
        else if (fragment && !target.anchors.includes(fragment)) {
          problems.push(`${doc.file}: the link to ${link}: ${target.file} has no heading #${fragment}`);
        }
      }
    }

    if (problems.length) throw new Error(`The docs, for the website:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  })();
  return checked;
}
