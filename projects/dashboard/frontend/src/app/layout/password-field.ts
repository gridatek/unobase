import { Component, input } from '@angular/core';
import { type FieldTree, FormField } from '@angular/forms/signals';
import {
  ScField,
  ScFieldErrors,
  ScLabel,
  ScPasswordGroup,
  ScPasswordInput,
  ScPasswordToggle,
} from '@semantic-components/ui';
import { SiEyeIcon, SiEyeOffIcon } from '@semantic-icons/lucide-icons';

/** A password: its label, its input with the button that shows it, and what is wrong with it. */
@Component({
  selector: 'app-password-field',
  imports: [
    FormField,
    ScField,
    ScFieldErrors,
    ScLabel,
    ScPasswordGroup,
    ScPasswordInput,
    ScPasswordToggle,
    SiEyeIcon,
    SiEyeOffIcon,
  ],
  template: `
    <div scField>
      <label scLabel>{{ label() }}</label>
      <div scPasswordGroup #group="scPasswordGroup">
        <input scPasswordInput [autocomplete]="autocomplete()" [formField]="field()" />
        <button scPasswordToggle>
          @if (group.visible()) {
            <svg siEyeOffIcon></svg>
            <span class="sr-only">Hide it</span>
          } @else {
            <svg siEyeIcon></svg>
            <span class="sr-only">Show it</span>
          }
        </button>
      </div>
      <div scFieldErrors></div>
    </div>
  `,
  host: { class: 'contents' },
})
export class PasswordField {
  readonly label = input('Password');
  readonly field = input.required<FieldTree<string>>();
  readonly autocomplete = input<'current-password' | 'new-password'>('new-password');
}
