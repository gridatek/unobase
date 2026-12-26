/**
 * Node's HTTP requests and responses ↔ the web's standard `Request` and `Response`: for the adapters of frameworks
 * built on Node's server (`@unobase/express`, `@unobase/fastify`).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';

import { ApiError } from '../errors.ts';
import { BodyTooLargeError } from './context.ts';

/** The methods a standard `Request` refuses. */
const UNSUPPORTED: ReadonlySet<string> = new Set(['CONNECT', 'TRACE', 'TRACK']);

const alreadyRead = () => new Error('Unobase: the request body is already read: install Unobase before the body parser');

/** Whether the request says that it has a body. */
function hasBody(req: IncomingMessage): boolean {
  const { 'transfer-encoding': encoding, 'content-length': length } = req.headers;
  return length !== '0' && (req.httpVersionMajor >= 2 || !!encoding || !!length);
}

/** The Node request each standard one was made of. */
const nodeRequests = new WeakMap<Request, IncomingMessage>();

/**
 * The standard `Request` of a Node request. Its body is read only if a route of the framework reads it: otherwise the
 * project's app reads it as usual. Its signal aborts when the client goes away before the response ends. A request that a
 * standard one can't be made of is the client's mistake: an `ApiError`.
 */
export function toRequest(req: IncomingMessage & { originalUrl?: string }, res: ServerResponse): Request {
  const method = (req.method ?? 'GET').toUpperCase();
  if (UNSUPPORTED.has(method)) throw new ApiError(405, 'method_not_allowed', `${method} is not supported`);
  const protocol = (req.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http';
  const url = URL.parse(req.originalUrl ?? req.url ?? '/', `${protocol}://${req.headers.host ?? 'localhost'}`);
  if (!url) throw ApiError.badRequest('bad_request', 'The address or the Host header is not valid');
  const headers = new Headers();
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!;
    if (!name.startsWith(':')) headers.append(name, req.rawHeaders[i + 1]!);
  }
  const aborts = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) aborts.abort();
  });
  const init: RequestInit & { duplex?: 'half' } = { method, headers, signal: aborts.signal };
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = lazyBody(req);
    init.duplex = 'half';
  }
  const request = new Request(url, init);
  nodeRequests.set(request, req);
  return request;
}

/**
 * The whole body of a request made by {@link toRequest}, put back for the project's app to read as usual; null for
 * another request. Over `maxBytes`, a {@link BodyTooLargeError}.
 */
export function peekNodeBody(request: Request, maxBytes: number): Promise<Uint8Array> | null {
  const req = nodeRequests.get(request);
  if (!req) return null;
  if (req.readableEnded) return Promise.reject(alreadyRead());
  if (!hasBody(req)) return Promise.resolve(new Uint8Array());
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stopListening = () => {
      req.off('readable', read);
      req.off('error', failed);
      req.off('close', failed);
    };
    const failed = () => {
      stopListening();
      reject(ApiError.badRequest('invalid_body', 'The request body was not received whole'));
    };
    const read = () => {
      // No read() of an empty stream: at its end, that announces the end, and the next reader waits for it for ever.
      while (req.readableLength > 0) {
        const chunk = req.read() as Buffer;
        size += chunk.length;
        chunks.push(chunk);
      }
      if (size > maxBytes) {
        stopListening();
        reject(new BodyTooLargeError(maxBytes));
        // The rest is read and not kept, for the client to get its answer. Later, for the same reason as below.
        setImmediate(() => req.resume());
        return;
      }
      if (!req.complete) return;
      stopListening();
      const body = Buffer.concat(chunks);
      if (body.length > 0) req.unshift(body);
      // Once Node has seen that nobody listens to `readable` any more: else the next reader would wait for ever.
      setImmediate(() => resolve(body));
    };
    if (req.destroyed) {
      failed();
      return;
    }
    // All there already: listening to `readable` would announce the end of an empty body, for the same reason.
    if (req.complete) {
      read();
      return;
    }
    req.on('readable', read);
    req.on('error', failed);
    req.on('close', failed);
  });
}

/** The Node request's body as a stream that starts reading only when it is read. */
function lazyBody(req: IncomingMessage): ReadableStream<Uint8Array> {
  let chunks: AsyncIterator<Buffer> | undefined;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        // Never an empty body for one that something else took: a function would run without its arguments.
        if (!chunks && req.readableEnded && hasBody(req)) throw alreadyRead();
        chunks ??= req[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
        const { done, value } = await chunks.next();
        if (done) controller.close();
        else controller.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      },
      async cancel() {
        await chunks?.return?.();
      },
      // Nothing read in advance: a stream fills its queue as soon as it exists, which would take the start of the body
      // from the project's app when the framework's routes don't read it.
    },
    { highWaterMark: 0 },
  );
}

/** Writes a standard `Response` to a Node response, streaming its body (Server-Sent Events) until it ends. */
export async function sendResponse(res: ServerResponse, response: Response, method = 'GET'): Promise<void> {
  res.statusCode = response.status;
  const cookies = response.headers.getSetCookie();
  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') res.setHeader(name, value);
  }
  if (cookies.length > 0) res.setHeader('Set-Cookie', cookies);
  if (!response.body || method.toUpperCase() === 'HEAD') {
    await response.body?.cancel().catch(() => {});
    res.end();
    return;
  }
  const reader = response.body.getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  res.once('close', cancel);
  // A stream that breaks off, also while the client isn't reading.
  reader.closed.catch(() => res.destroy());
  res.flushHeaders();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (res.destroyed) {
        cancel();
        return;
      }
      if (!res.write(value)) {
        await new Promise<void>((resolve) => {
          const go = () => {
            res.off('drain', go);
            res.off('close', go);
            resolve();
          };
          res.on('drain', go);
          res.on('close', go);
        });
      }
    }
    res.end();
  } catch {
    if (!res.destroyed) res.destroy();
  } finally {
    res.off('close', cancel);
  }
}
