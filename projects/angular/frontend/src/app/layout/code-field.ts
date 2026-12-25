import { Component, input } from '@angular/core';
import { type FieldTree, FormField } from '@angular/forms/signals';
import {
  ScField,
  ScFieldErrors,
  ScLabel,
  ScOtpInput,
  ScOtpInputGroup,
  ScOtpInputSlot,
} from '@semantic-components/ui';

/** The 6 digits an authenticator app shows. */
@Component({
  selector: 'app-code-field',
  imports: [FormField, ScField, ScFieldErrors, ScLabel, ScOtpInput, ScOtpInputGroup, ScOtpInputSlot],
  template: `
    <div scField>
      <label scLabel>Code</label>
      <div scOtpInput slotLabel="Digit {index} of {length}" [formField]="field()">
        <div scOtpInputGroup>
          <input scOtpInputSlot />
          <input scOtpInputSlot />
          <input scOtpInputSlot />
          <input scOtpInputSlot />
          <input scOtpInputSlot />
          <input scOtpInputSlot />
        </div>
      </div>
      <div scFieldErrors></div>
    </div>
  `,
  host: { class: 'contents' },
})
export class CodeField {
  readonly field = input.required<FieldTree<string>>();
}
