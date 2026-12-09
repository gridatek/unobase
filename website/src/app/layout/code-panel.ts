import { ChangeDetectionStrategy, Component, input, ViewEncapsulation } from '@angular/core';

/**
 * Code on a dark panel, whatever the page's theme, under its file name. The content is a `<pre>`, written in the
 * page's template (Angular and Prettier keep whitespace only there); spans with the classes `kw` (keyword), `str`
 * (string) and `cm` (comment) colour it, the same in light and dark mode.
 */
@Component({
  selector: 'app-code-panel',
  template: `
    <div class="code-panel overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-200">
      <div class="border-b border-zinc-800 px-4 py-2.5 font-mono text-xs text-zinc-400">{{ title() }}</div>
      <ng-content />
    </div>
  `,
  styles: `
    .code-panel pre {
      margin: 0;
      overflow-x: auto;
      padding: 1rem 1.25rem;
      font-family: var(--font-mono);
      font-size: 0.875rem;
      line-height: 1.7;
    }
    .code-panel .kw {
      color: #fafafa;
      font-weight: 600;
    }
    .code-panel .str {
      color: #86efac;
    }
    .code-panel .cm {
      color: #a1a1aa;
    }
  `,
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CodePanel {
  readonly title = input.required<string>();
}
