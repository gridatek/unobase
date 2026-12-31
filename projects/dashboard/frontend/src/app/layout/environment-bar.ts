import { Component } from '@angular/core';

import { environment } from '../environments';

/** Which environment it is: at the top of every page, always in view. The frames count its 2rem. */
@Component({
  selector: 'app-environment-bar',
  template: `{{ environment.name }}`,
  host: {
    class: 'sticky top-0 z-20 flex h-8 items-center justify-center text-xs font-semibold tracking-wide uppercase',
    '[class]': "environment.careful ? 'bg-red-700 text-white' : 'bg-muted text-muted-foreground'",
    'data-testid': 'environment',
  },
})
export class EnvironmentBar {
  protected readonly environment = environment;
}
