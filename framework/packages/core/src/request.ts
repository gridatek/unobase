import { AsyncResource } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { createRuntime, type Handled, type UnobaseOptions, type Unobase } from './backend.ts';
import { ApiError, type ErrorBody } from './errors.ts';
import { sendResponse, toRequest } from './http/node.ts';
import type { RouteInfo } from './http/router.ts';

/** {@link Unobase.handle} for a Node request. One that nothing can read (a wrong `Host`, TRACE) is answered here. */
export async function handleNode(
  unobase: Unobase,
  req: IncomingMessage & { originalUrl?: string },
  res: ServerResponse,
  remoteAddress: string | undefined,
): Promise<Handled> {
  let request: Request;
  try {
    request = toRequest(req, res);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { response: Response.json({ error: error.code, message: error.message } satisfies ErrorBody, { status: error.status }) };
  }
  const handled = await unobase.handle(request, { remoteAddress, sent: req.originalUrl ?? req.url });
  if (handled.response) return handled;
  const run = <T>(app: () => T): T =>
    handled.run(() => {
      // Their events come from the connection: a route that listens to them (`req.on('data')`, `res.on('close')`) is in its request too.
      req.emit = AsyncResource.bind(req.emit);
      res.emit = AsyncResource.bind(res.emit);
      return app();
    });
  return { ...handled, run };
}

/** A response of the project's framework, to {@link addHeaders} to. */
interface ProjectResponse {
  get(name: string): string | null | undefined;
  set(name: string, value: string): void;
  append(name: string, value: string): void;
}

/**
 * The framework's headers on the project's response, with those it has: the CORS ones once, whatever its own `cors()` put
 * (a browser refuses two), `Vary` together with its own, a renewed cookie besides its own; any other one is the project's.
 */
export function addHeaders(headers: Headers, response: ProjectResponse): void {
  for (const [name, value] of headers) {
    const own = response.get(name);
    if (name === 'set-cookie') response.append(name, value);
    else if (name === 'vary') response.set(name, joined(own, value));
    else if (!own || name.startsWith('access-control-')) response.set(name, value);
  }
}

/** The names of two `Vary` headers, each once. */
function joined(own: string | null | undefined, more: string): string {
  const names = `${own ?? ''},${more}`.split(',').map((name) => name.trim()).filter(Boolean);
  return names.filter((name, i) => names.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === i).join(', ');
}

/** Node middleware shared by Express and Nest. Leave the body untouched for application routes. */
export function nodeMiddleware(unobase: Unobase) {
  return async (
    req: IncomingMessage & { originalUrl?: string },
    res: ServerResponse,
    next: (error?: unknown) => void,
  ) => {
    let handled: Handled;
    try {
      handled = await handleNode(unobase, req, res, req.socket.remoteAddress);
      if (handled.response) {
        await sendResponse(res, handled.response, req.method);
        return;
      }
      addHeaders(handled.headers, {
        get: (name) => res.getHeader(name)?.toString(),
        set: (name, value) => res.setHeader(name, value),
        append: (name, value) => res.appendHeader(name, value),
      });
    } catch (error) {
      next(error);
      return;
    }
    handled.run(next);
  };
}

/** For frameworks without a ready hook. Mount first, discover the project's routes at start. */
export async function mountRuntime(
  options: UnobaseOptions,
  mount: (backend: Unobase) => void,
  routes: () => RouteInfo[],
) {
  const backend = await createRuntime(options, routes);
  try {
    mount(backend);
  } catch (error) {
    await backend.close();
    throw error;
  }
  return backend;
}
