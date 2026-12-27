import assert from 'node:assert/strict';

import WebSocket from 'ws';

import { assertDocumented, REALTIME_ERROR_CODES } from './contract.ts';

/**
 * A realtime socket (docs/features/realtime.md, "The socket"), with a queue of the messages it received. A message that
 * the API's document doesn't describe, either way, fails the test: a wrong one on purpose goes through `ws.send`.
 */
export class RealtimeSocket {
  readonly ws: WebSocket;
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly messages: any[] = [];
  /** The error codes of the test's own `onMessage`: the framework's are in the document. */
  readonly ownCodes = new Set<string>();
  readonly #waiting: ((message: any) => void)[] = [];
  #joins = 0;

  constructor(port: number, headers: Record<string, string> = {}) {
    this.ws = new WebSocket(`ws://localhost:${port}/api/realtime/socket`, { headers });
    this.ws.on('message', (data) => {
      const message = JSON.parse(data.toString());
      assertDocumented('RealtimeServerMessage', message);
      if (message.type === 'error' && !this.ownCodes.has(message.code)) {
        assert.ok(REALTIME_ERROR_CODES.has(message.code), `Not in openapi.yaml, RealtimeErrorCode: ${message.code}`);
      }
      const waiter = this.#waiting.shift();
      if (waiter) waiter(message);
      else this.messages.push(message);
    });
    this.closed = new Promise((resolve) =>
      this.ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })),
    );
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) resolve();
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  send(message: object): void {
    const text = JSON.stringify(message);
    assertDocumented('RealtimeClientMessage', JSON.parse(text));
    this.ws.send(text);
  }

  next(timeoutMs = 5000): Promise<any> {
    const queued = this.messages.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
        reject(new Error('timeout waiting for a message'));
      }, timeoutMs);
      const waiter = (message: any) => {
        clearTimeout(timer);
        resolve(message);
      };
      this.#waiting.push(waiter);
    });
  }

  /** Joins a channel, from a position if given: its answer (by its `ref`: the members may come before), and what came before it. */
  async join(channel: string, position?: string): Promise<{ answer: any; before: any[] }> {
    const ref = String(++this.#joins);
    this.send({ type: 'join', channel, position, ref });
    const before: any[] = [];
    for (;;) {
      const { ref: answered, ...message } = await this.next();
      if (answered === ref) return { answer: message, before };
      before.push(message);
    }
  }

  close(): void {
    this.ws.close();
  }
}

/** A socket logged in with a token, or with what the headers say: its `ready` message, or how it was closed. */
export async function openSocket(
  port: number,
  { token, headers }: { token?: string; headers?: Record<string, string> },
): Promise<RealtimeSocket & { ready: any }> {
  const socket = new RealtimeSocket(port, headers);
  await socket.opened();
  if (token !== undefined) socket.send({ type: 'auth', token });
  const ready = await Promise.race([socket.next(), socket.closed]);
  return Object.assign(socket, { ready });
}
