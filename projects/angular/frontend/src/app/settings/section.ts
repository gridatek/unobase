import { Component, input } from '@angular/core';
import {
  ScCard,
  ScCardBody,
  ScCardDescription,
  ScCardHeader,
  ScCardTitle,
  ScFieldGroup,
} from '@semantic-components/ui';

/** One part of the settings: its title, what it is for, and what it changes. */
@Component({
  selector: 'app-section',
  imports: [ScCard, ScCardBody, ScCardDescription, ScCardHeader, ScCardTitle, ScFieldGroup],
  template: `
    <section [attr.aria-label]="name()">
      <div scCard>
        <div scCardHeader>
          <h2 scCardTitle>{{ name() }}</h2>
          <p scCardDescription>{{ description() }}</p>
        </div>
        <div scCardBody scFieldGroup><ng-content /></div>
      </div>
    </section>
  `,
})
export class Section {
  readonly name = input.required<string>();
  readonly description = input.required<string>();
}
