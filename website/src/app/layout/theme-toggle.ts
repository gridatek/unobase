import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { SiMoonIcon, SiSunIcon } from '@semantic-icons/lucide-icons';
import { ScButton, ScPresetManager } from '@semantic-components/ui';

/**
 * Light or dark: the system's until the user picks one, then theirs (kept by semantic-components' ScPresetManager,
 * whose script, added when the server renders the page, sets `dark` before the first paint). Both icons are in the
 * page and CSS shows one, so a prerendered page shows the right one from the start.
 */
@Component({
  selector: 'app-theme-toggle',
  imports: [ScButton, SiMoonIcon, SiSunIcon],
  template: `
    <button
      scButton
      variant="ghost"
      size="icon"
      type="button"
      aria-label="Dark mode"
      [attr.aria-pressed]="presets.isDark()"
      (click)="presets.toggleMode()"
    >
      <svg siMoonIcon class="dark:hidden" aria-hidden="true"></svg>
      <svg siSunIcon class="hidden dark:block" aria-hidden="true"></svg>
    </button>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ThemeToggle {
  protected readonly presets = inject(ScPresetManager);
}
