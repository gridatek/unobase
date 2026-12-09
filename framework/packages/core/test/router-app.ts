/** The framework's routes answering requests directly, without a server or an adapter: for unit tests. */
import { createErrorHandler } from '../src/errors.ts';
import { UnobaseContext } from '../src/http/context.ts';
import { UnobaseRouter } from '../src/http/router.ts';

export class TestApp extends UnobaseRouter {
  readonly #devMode: boolean;

  constructor(devMode = false) {
    super();
    this.#devMode = devMode;
  }

  /** The response to a request on `path`: 404 when no route answers. */
  async request(path: string, init?: RequestInit): Promise<Response> {
    const c = new UnobaseContext(new Request(new URL(path, 'http://localhost'), init));
    return (await this.dispatch(c, createErrorHandler(this.#devMode))) ?? new Response(null, { status: 404 });
  }
}
