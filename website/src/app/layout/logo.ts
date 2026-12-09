import { ChangeDetectionStrategy, Component, input, ViewEncapsulation } from '@angular/core';

/**
 * The 1b tile, edge to edge (no margin). Its colour is the CSS `color`: the theme's primary by default (`--primary`
 * in styles.css, light and dark), any other with a class (`<app-logo class="text-foreground" />`); the "1b" is
 * `--primary-foreground`.
 */
@Component({
  selector: 'app-logo',
  template: `
    <svg [attr.width]="size()" [attr.height]="size()" viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="16" fill="currentColor" />
      <path
        d="M14 22 L21 17 V47 M34 17 V47 M34 39 A8 8 0 1 0 50 39 A8 8 0 1 0 34 39"
        fill="none"
        class="stroke-primary-foreground"
        stroke-width="5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  `,
  // :where(): no specificity, so any class given to <app-logo> wins over the default colour.
  styles: `
    :where(app-logo) {
      display: inline-flex;
      color: var(--color-primary);
    }
  `,
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Logo {
  readonly size = input(28);
}
