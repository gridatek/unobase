/**
 * A software passkey authenticator for the tests (docs/auth/passwordless.md, "Tests"): a real P-256 key making real WebAuthn
 * answers, as the browser's `PublicKeyCredential.toJSON()` gives them. Attestation "none". Each option bends one rule,
 * so the tests can check the backend refuses it: another origin or RP ID, no user verification, a counter going back.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest();

/** What a ceremony may change from the honest answer. */
export interface Bend {
  /** The page's origin the browser reports (default: the authenticator's). */
  origin?: string;
  /** The RP ID the device signs for (default: the one in the options). */
  rpId?: string;
  /** The challenge the device signs (default: the one in the options). */
  challenge?: string;
  /** User verification (Face ID, fingerprint, PIN) done; default true. */
  userVerified?: boolean;
  /** The signature counter to send (default: one more than the last, or 0 for a synced passkey). */
  counter?: number;
}

interface CreationOptions {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string };
  authenticatorSelection?: { userVerification?: string; residentKey?: string };
}

interface RequestOptions {
  challenge: string;
  rpId?: string;
}

export class SoftAuthenticator {
  readonly credentialId = randomBytes(16);
  readonly #key: { privateKey: KeyObject; publicKey: KeyObject };
  #counter: number;
  #rpId = 'localhost';
  #userHandle = '';

  /** The page's origin, as the browser reports it. */
  readonly origin: string;

  /** `synced`: like a passkey in a password manager, the counter is always 0. */
  constructor(origin: string, { synced = false }: { synced?: boolean } = {}) {
    this.origin = origin;
    this.#key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.#counter = synced ? -1 : 0;
  }

  get id(): string {
    return b64url(this.credentialId);
  }

  /** `navigator.credentials.create()`: a new passkey for the options of `/api/auth/passkey/generate-register-options`. */
  create(options: CreationOptions, bend: Bend = {}): Record<string, unknown> {
    this.#rpId = options.rp.id ?? 'localhost';
    this.#userHandle = options.user.id;
    const jwk = this.#key.publicKey.export({ format: 'jwk' });
    const cosePublicKey = cbor(
      new Map<number, unknown>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, Buffer.from(jwk.x!, 'base64url')],
        [-3, Buffer.from(jwk.y!, 'base64url')],
      ]),
    );
    const credentialIdLength = Buffer.alloc(2);
    credentialIdLength.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([
      this.#authHeader(bend, 0x40, Math.max(this.#counter, 0)),
      Buffer.alloc(16), // AAGUID: all zeros, as most platforms send with attestation "none"
      credentialIdLength,
      this.credentialId,
      cosePublicKey,
    ]);
    const attestationObject = cbor(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ]),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: this.#clientData('webauthn.create', options.challenge, bend),
        attestationObject: b64url(attestationObject),
        transports: ['internal'],
      },
    };
  }

  /** `navigator.credentials.get()`: the signature for the options of `/api/auth/passkey/generate-authenticate-options`. */
  get(options: RequestOptions, bend: Bend = {}): Record<string, unknown> {
    if (this.#counter >= 0) this.#counter += 1;
    const authData = this.#authHeader(bend, 0, Math.max(this.#counter, 0), options.rpId);
    const clientDataJSON = this.#clientData('webauthn.get', options.challenge, bend);
    const signature = sign('sha256', Buffer.concat([authData, sha256(Buffer.from(clientDataJSON, 'base64url'))]), {
      key: this.#key.privateKey,
      dsaEncoding: 'der',
    });
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON,
        authenticatorData: b64url(authData),
        signature: b64url(signature),
        userHandle: this.#userHandle,
      },
    };
  }

  /** rpIdHash, flags, counter: the first 37 bytes of the authenticator data. */
  #authHeader(bend: Bend, extraFlags: number, counter: number, rpId?: string): Buffer {
    const userVerified = bend.userVerified ?? true;
    // UP (user present), UV (user verified), BE and BS (backed up: a synced passkey), AT (attested data follows).
    const flags = 0x01 | (userVerified ? 0x04 : 0) | (this.#counter < 0 ? 0x18 : 0) | extraFlags;
    const count = Buffer.alloc(4);
    count.writeUInt32BE(bend.counter ?? counter);
    return Buffer.concat([sha256(bend.rpId ?? rpId ?? this.#rpId), Buffer.from([flags]), count]);
  }

  #clientData(type: string, challenge: string, bend: Bend): string {
    const data = {
      type,
      challenge: bend.challenge ?? challenge,
      origin: bend.origin ?? this.origin,
      crossOrigin: false,
    };
    return b64url(Buffer.from(JSON.stringify(data)));
  }
}

/** The CBOR WebAuthn needs: maps, integers, byte and text strings. */
function cbor(value: unknown): Buffer {
  const head = (major: number, length: number): Buffer => {
    if (length < 24) return Buffer.from([(major << 5) | length]);
    if (length < 0x100) return Buffer.from([(major << 5) | 24, length]);
    const bytes = Buffer.alloc(3);
    bytes[0] = (major << 5) | 25;
    bytes.writeUInt16BE(length, 1);
    return bytes;
  };
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (value instanceof Map) {
    const parts = [head(5, value.size)];
    for (const [k, v] of value) parts.push(cbor(k), cbor(v));
    return Buffer.concat(parts);
  }
  throw new Error(`cbor: ${typeof value}`);
}
