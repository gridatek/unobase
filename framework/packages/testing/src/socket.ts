import assert from 'node:assert/strict';

import ajv2020 from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import WebSocket from 'ws';

import { fixedSpec } from '../../openapi/src/routes.ts';

/** Whether a message is as the API's document says (RealtimeServerMessage), with nothing it doesn't list. */
const isDocumented = (() => {
  const ajv = new ajv2020.default({ strict: false });
  ajvFormats.default(ajv);
  const { schemas } = fixedSpec().components as { schemas: Record<string, { oneOf?: object[] }> };
  const messages = schemas['RealtimeServerMessage']!;
  messages.oneOf = messages.oneOf!.map((message) => ({ ...message, additionalProperties: false }));
  return ajv.compile({ $ref: '#/components/schemas/RealtimeServerMessage', components: { schemas } });
})();

/**
 * A realtime socket (docs/features/realtime.md, "The socket"), with a queue of the messages it received. One that the
 * API's document doesn't describe fails the test.
 */
export class RealtimeSocket {
  readonly ws: WebSocket;
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly messages: any[] = [];
  readonly #waiting: ((message: any) => void)[] = [];

  constructor(port: number, headers: Record<string, string> = {}) {
    this.ws = new WebSocket(`ws://localhost:${port}/api/realtime/socket`, { headers });
    this.ws.on('message', (data) => {
      const message = JSON.parse(data.toString());
      assert.ok(isDocumented(message), `Not in openapi.yaml, RealtimeServerMessage: ${data}`);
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
    this.ws.send(JSON.stringify(message));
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

  /** Joins a channel, from a position if given: its answer, and what came before it. */
  async join(channel: string, position?: string): Promise<{ answer: any; before: any[] }> {
    this.send({ type: 'join', channel, position });
    const before: any[] = [];
    for (;;) {
      const message = await this.next();
      if (message.channel === channel && ['joined', 'error'].includes(message.type)) return { answer: message, before };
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
