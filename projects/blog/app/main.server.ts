/** The same app, rendered by server.ts. */
import { type HttpInterceptorFn, HttpResponse, provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import { inject, mergeApplicationConfig, REQUEST, RESPONSE_INIT } from '@angular/core';
import { bootstrapApplication, type BootstrapContext } from '@angular/platform-browser';
import { provideServerRendering, RenderMode, withRoutes } from '@angular/ssr';
import { tap } from 'rxjs';

import { App } from './app';
import { appConfig } from './app.config';

/** The server calls the API as whoever asks for the page: their cookies go with it. */
const asVisitor: HttpInterceptorFn = (request, next) => {
  const cookie = inject(REQUEST)?.headers.get('cookie');
  const page = inject(RESPONSE_INIT);
  if (!cookie || !request.url.startsWith('/api/')) return next(request);
  return next(request.clone({ setHeaders: { cookie } })).pipe(
    tap((event) => {
      if (!page || !(event instanceof HttpResponse)) return;
      // A session in use is renewed now and then: its new cookie goes back with the page.
      const headers = new Headers(page.headers);
      for (const renewed of event.headers.getAll('set-cookie') ?? []) headers.append('set-cookie', renewed);
      page.headers = headers;
    }),
  );
};

const config = mergeApplicationConfig(appConfig, {
  providers: [
    provideHttpClient(withFetch(), withInterceptors([asVisitor])),
    // At each request: the posts change, and so does who reads them.
    provideServerRendering(withRoutes([{ path: '**', renderMode: RenderMode.Server }])),
  ],
});

export default (context: BootstrapContext) => bootstrapApplication(App, config, context);
