/**
 * What is at the other end, for the tests: a browser's push service, on a local port, and the devices registered there. A
 * device decrypts what it gets as a browser does (RFC 8291, `aes128gcm`), without the library that encrypted it.
 */
import { createDecipheriv, createECDH, type ECDH, hkdfSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export class PushService {
  readonly devices = new Map<string, FakeDevice>();
  #server: Server | undefined;

  async start(): Promise<void> {
    this.#server = createServer(async (request, response) => {
      const body = Buffer.concat(await request.toArray());
      const device = this.devices.get(request.url!);
      if (device) device.requests.push({ headers: request.headers, body });
      const answer = device?.answers.shift() ?? (device ? 201 : 404);
      if (answer === 'lost') return void request.socket.destroy();
      if (typeof answer === 'object') {
        response.writeHead(answer.cut, { 'Content-Length': 100 }).write('half');
        return void setTimeout(() => request.socket.destroy(), 50);
      }
      response.writeHead(answer, answer === 301 ? { Location: 'http://169.254.169.254/' } : {}).end(answer >= 400 ? 'why not' : '');
    }).listen(0);
    await once(this.#server, 'listening');
  }

  stop(): void {
    this.#server?.close();
    this.#server?.closeAllConnections();
  }

  device(): FakeDevice {
    const path = `/device/${randomBytes(8).toString('hex')}`;
    const { port } = this.#server!.address() as AddressInfo;
    const device = new FakeDevice(`http://localhost:${port}${path}`);
    this.devices.set(path, device);
    return device;
  }
}

export class FakeDevice {
  readonly endpoint: string;
  /** What the service answers next, one at a time; then 201. `cut`: this status, then the connection. `lost`: taken, no answer. */
  readonly answers: (number | { cut: number } | 'lost')[] = [];
  readonly requests: { headers: IncomingHttpHeaders; body: Buffer }[] = [];
  readonly #keys: ECDH = createECDH('prime256v1');
  readonly #auth = randomBytes(16);

  constructor(endpoint: string) {
    this.endpoint = endpoint;
    this.#keys.generateKeys();
  }

  /** `PushSubscription.toJSON()`. */
  get subscription() {
    return {
      endpoint: this.endpoint,
      expirationTime: null,
      keys: { p256dh: this.#keys.getPublicKey('base64url'), auth: this.#auth.toString('base64url') },
    };
  }

  /** The notifications it got. */
  get notifications(): Record<string, string>[] {
    return this.requests.map(({ body }) => JSON.parse(this.#decrypt(body)));
  }

  #decrypt(message: Buffer): string {
    const salt = message.subarray(0, 16);
    const sender = message.subarray(21, 21 + message[20]!);
    const content = message.subarray(21 + message[20]!);
    const derive = (key: Buffer, from: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync('sha256', key, from, info, length));
    const info = Buffer.concat([Buffer.from('WebPush: info\0'), this.#keys.getPublicKey(), sender]);
    const secret = derive(this.#keys.computeSecret(sender), this.#auth, info, 32);
    const decipher = createDecipheriv('aes-128-gcm', derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16), derive(secret, salt, 'Content-Encoding: nonce\0', 12));
    decipher.setAuthTag(content.subarray(-16));
    const padded = Buffer.concat([decipher.update(content.subarray(0, -16)), decipher.final()]);
    return padded.subarray(0, padded.lastIndexOf(2)).toString('utf8');
  }
}
