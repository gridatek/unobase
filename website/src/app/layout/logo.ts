import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** The 1b tile, in the brand colour. */
@Component({
  selector: 'app-logo',
  template: `
    <svg [attr.width]="size()" [attr.height]="size()" viewBox="0 0 64 64" aria-hidden="true">
      <rect x="2" y="2" width="60" height="60" rx="15" class="fill-brand" />
      <path
        d="M14 22 L21 17 V47 M34 17 V47 M34 39 A8 8 0 1 0 50 39 A8 8 0 1 0 34 39"
        fill="none"
        stroke="#ffffff"
        stroke-width="5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  `,
  host: { class: 'inline-flex' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Logo {
  readonly size = input(28);
}
