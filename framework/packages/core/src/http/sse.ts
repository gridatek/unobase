import { logError } from '../log.ts';
import type { Context } from './context.ts';

interface SSEMessage {
  data: string;
  event?: string;
  id?: string;
}

/** An open Server-Sent Events stream (see {@link streamSSE}). */
export interface SSEStream {
  /** Writes text as is (a comment `: ping\n\n`, `retry: 2000\n\n`). Lasts until the client has read it, or is gone. */
  write(text: string): Promise<void>;
  /** Writes an event. */
  writeSSE(message: SSEMessage): Promise<void>;
  /** Ends the stream. */
  close(): Promise<void>;
  /** Breaks the connection: a client that doesn't read would never see the end. */
  abort(): void;
  /** Calls `listener` when the client goes away. */
  onAbort(listener: () => void): void;
}

/**
 * A Server-Sent Events response: `run` writes to the stream while it is open; the stream ends when `run` returns.
 */
export function streamSSE(c: Context, run: (stream: SSEStream) => Promise<void>): Response {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const listeners: (() => void)[] = [];
  /** The writes the client hasn't read yet. */
  const unread: (() => void)[] = [];
  const read = () => {
    for (const resolve of unread.splice(0)) resolve();
  };
  const gone = () => {
    if (closed) return;
    closed = true;
    read();
    for (const listener of listeners) listener();
  };
  const body = new ReadableStream<Uint8Array>({
    start: (ctl) => {
      controller = ctl;
    },
    // Called each time the queue is empty again.
    pull: read,
    cancel: gone,
  });
  c.req.raw.signal?.addEventListener('abort', gone, { once: true });

  const stream: SSEStream = {
    write: async (text) => {
      if (closed) return;
      controller.enqueue(encoder.encode(text));
      if (controller.desiredSize! <= 0) await new Promise<void>((resolve) => unread.push(resolve));
    },
    writeSSE: (message) => stream.write(formatSSE(message)),
    close: async () => {
      if (closed) return;
      closed = true;
      read();
      try {
        controller.close();
      } catch {
        // already closed
      }
    },
    abort: () => {
      if (closed) return;
      closed = true;
      read();
      // Node's own code for it: a server that logs its streams' errors knows this one is the client's.
      controller.error(
        Object.assign(new Error('Stream closed: the client is not reading'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }),
      );
    },
    onAbort: (listener) => {
      listeners.push(listener);
    },
  };

  queueMicrotask(() => {
    run(stream)
      .catch((e: unknown) => logError('stream', e))
      .finally(() => void stream.close());
  });
  return new Response(body, {
    status: 200,
    // no-transform: a middleware that compresses (Express's compression) would keep the events until its buffer is full.
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' },
  });
}

/** An event in the SSE format: `event:`, one `data:` line per line, `id:`, then a blank line. */
function formatSSE(message: SSEMessage): string {
  const lines: string[] = [];
  if (message.event) lines.push(`event: ${message.event}`);
  for (const line of message.data.split(/\r\n|\r|\n/)) lines.push(`data: ${line}`);
  if (message.id !== undefined) lines.push(`id: ${message.id}`);
  return `${lines.join('\n')}\n\n`;
}
