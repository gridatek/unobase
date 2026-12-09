import { Location } from '@angular/common';
import { inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';

/**
 * Whether the page uses the window's whole width (the docs), so the header and footer line up with it. It starts from
 * the address (Location): the router's URL is still `/` until its first navigation, which made the prerendered docs
 * page's header narrow, then wide again, while the app took it over.
 */
export function fullWidth(): Signal<boolean> {
  const router = inject(Router);
  const isDocs = (url: string) => url === '/docs' || url.startsWith('/docs/') || url.startsWith('/docs#');
  return toSignal(
    router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => isDocs(event.urlAfterRedirects)),
    ),
    { initialValue: isDocs(inject(Location).path()) },
  );
}
