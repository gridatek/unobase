import type { UnobaseContext } from './context.ts';

export interface SSEMessage {
  data: string;
  event?: string;
  id?: string;
}

/** An open Server-Sent Events stream (see {@link streamSSE}). */
export interface SSEStream {
  /** Writes text as is (a comment `: ping\n\n`, `retry: 2000\n\n`). */
  write(text: string): Promise<void>;
  /** Writes an event. */
  writeSSE(message: SSEMessage): Promise<void>;
  /** Ends the stream. */
  close(): Promise<void>;
  /** Calls `listener` when the client goes away. */
  onAbort(listener: () => void): void;
}

/**
 * A Server-Sent Events response: `run` writes to the stream while it is open; the stream ends when `run` returns.
 */
export function streamSSE(c: UnobaseContext, run: (stream: SSEStream) => Promise<void>): Response {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const listeners: (() => void)[] = [];
  const abort = () => {
    if (closed) return;
    closed = true;
    for (const listener of listeners) listener();
  };
  const body = new ReadableStream<Uint8Array>({
    start: (ctl) => {
      controller = ctl;
    },
    cancel: abort,
  });
  c.req.raw.signal?.addEventListener('abort', abort, { once: true });

  const stream: SSEStream = {
    write: async (text) => {
      if (!closed) controller.enqueue(encoder.encode(text));
    },
    writeSSE: (message) => stream.write(formatSSE(message)),
    close: async () => {
      if (closed) return;
      closed = true;
      try {
        controller.close();
      } catch {
        // already closed
      }
    },
    onAbort: (listener) => {
      listeners.push(listener);
    },
  };

  queueMicrotask(() => {
    run(stream)
      .catch((e: unknown) => console.error('Unobase: stream failed', e))
      .finally(() => void stream.close());
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
  });
}

/** An event in the SSE format: `event:`, one `data:` line per line, `id:`, then a blank line. */
export function formatSSE(message: SSEMessage): string {
  const lines: string[] = [];
  if (message.event) lines.push(`event: ${message.event}`);
  for (const line of message.data.split(/\r\n|\r|\n/)) lines.push(`data: ${line}`);
  if (message.id !== undefined) lines.push(`id: ${message.id}`);
  return `${lines.join('\n')}\n\n`;
}
