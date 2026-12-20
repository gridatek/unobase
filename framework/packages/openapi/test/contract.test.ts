/**
 * The HTTP contract, as 1.0 will promise it (spec/openapi.yaml): every route the framework's features serve is a path of
 * the spec, every error code they send is in its list (ErrorCode), and the live channels' protocol (WebSocket) is
 * written down too: the messages each side sends, and its error codes (LiveErrorCode). Read from the sources, so a new
 * route, code or message without its line in the spec fails here.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

const PACKAGES = resolve(import.meta.dirname, '../..');
const spec = parse(readFileSync(resolve(import.meta.dirname, '../spec/openapi.yaml'), 'utf8')) as {
  paths: Record<string, unknown>;
  components: {
    schemas: Record<string, { enum?: string[]; oneOf?: { properties: { type: { const: string } } }[] }>;
    responses: Record<string, { description?: string }>;
  };
};

/** A source without its comments: an example in a doc comment is no route. */
const code = (text: string) =>
  text
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    .join('\n');

/** The framework's sources: every package's src/, but the client's and the tests' helpers. */
function sources(): { file: string; text: string }[] {
  const found: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) found.push({ file: path, text: code(readFileSync(path, 'utf8')) });
    }
  };
  for (const name of readdirSync(PACKAGES)) {
    if (name === 'client' || name === 'testing') continue;
    try {
      walk(join(PACKAGES, name, 'src'));
    } catch {
      // A package without src/.
    }
  }
  return found;
}

const SOURCES = sources();
const LIVE_FILE = join('realtime', 'src', 'live.ts');
const LIVE = SOURCES.find((s) => s.file.endsWith(LIVE_FILE))!.text;
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]!);

test('every route the features serve is a path of the spec', () => {
  const routes = SOURCES.flatMap(({ text }) => all(text, /\.(?:get|post|put|patch|delete)\(\s*['`](\/[^'`]+)['`]/g))
    // The admin page (its files, open to all), not the API.
    .filter((route) => route !== '/admin' && route !== '/admin/*')
    .map((route) => route.replace(/:([A-Za-z]+)/g, '{}'));
  const paths = new Set(Object.keys(spec.paths).map((path) => path.replace(/\{[^}]+\}/g, '{}')));
  assert.deepEqual(sorted(routes.filter((route) => !paths.has(route))), []);
});

test("a rate-limited route (limit(c, …), auth.rate-limit.*) lists its 429 too_many_requests", () => {
  const routes = readFileSync(join(PACKAGES, 'auth', 'src', 'routes.ts'), 'utf8');
  const limited = all(code(routes), /\.post\(\s*'(\/[^']+)',\s*async \(c\) => \{(?:(?!\.post\()[^])*?await limit\(c, '[a-z]+'\);/g);
  assert.ok(limited.length >= 8, `the limited routes, read from auth's routes.ts: ${limited.join(', ')}`);
  const resolveResponse = (r: { $ref?: string; description?: string } | undefined) =>
    r?.$ref ? spec.components.responses[r.$ref.split('/').pop()!] : r;
  const missing = limited.filter((route) => {
    const post = (spec.paths[route] as { post?: { responses: Record<string, { $ref?: string; description?: string }> } }).post;
    return !resolveResponse(post?.responses['429'])?.description?.includes('too_many_requests');
  });
  assert.deepEqual(sorted(missing), []);
});

test('an operation with a request body lists its 413 payload_too_large', () => {
  type Operation = { requestBody?: unknown; responses?: Record<string, unknown> };
  const missing = Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item as Record<string, Operation>)
      .filter(([, operation]) => operation.requestBody && !operation.responses?.['413'])
      .map(([method]) => `${method} ${path}`),
  );
  assert.deepEqual(missing, []);
});

test("the HTTP error codes: what the features send is ErrorCode's list, no more, no less", () => {
  // live.ts's codes are the socket's (LiveErrorCode, below).
  const http = SOURCES.filter(({ file }) => !file.endsWith(LIVE_FILE));
  const sent = http.flatMap(({ file, text }) => [
    ...all(text, /ApiError\.\w+\(\s*'([a-z_]+)'/g),
    ...all(text, /new ApiError\(\s*\d+,\s*'([a-z_]+)'/g),
    ...all(text, /\bjson\(\s*\d+,\s*'([a-z_]+)'/g),
    ...all(text, /\berrorBody\(\s*\w+,\s*\d+,\s*'([a-z_]+)'/g),
    ...all(text, /\berror:\s*'([a-z_]+)'/g),
    // The rpc feature's argument problems, and core's codes of a framework's own client errors (CLIENT_CODES).
    ...all(text, /\bcode:\s*'([a-z_]+)'/g),
    ...(file.endsWith(join('core', 'src', 'errors.ts')) ? all(text, /^\s+\d{3}: '([a-z_]+)'/gm) : []),
    ...(file.endsWith(join('core', 'src', 'errors.ts')) ? all(text, /\?\? '([a-z_]+)'/g) : []),
  ]);
  assert.deepEqual(sorted(spec.components.schemas['ErrorCode']?.enum ?? []), sorted(sent));
});

test("the live channels' protocol: the client's messages, the backend's, and the socket's error codes", () => {
  const types = (schema: string) =>
    sorted((spec.components.schemas[schema]?.oneOf ?? []).map((message) => message.properties.type.const));
  // The client's: those live.ts answers.
  assert.deepEqual(
    types('LiveClientMessage'),
    sorted([...all(LIVE, /type === '([a-z_]+)'/g), ...all(LIVE, /case '([a-z_]+)'/g)]),
  );
  // The backend's: those it sends.
  assert.deepEqual(types('LiveServerMessage'), sorted(all(LIVE, /\btype: '([a-z_]+)'/g)));
  assert.deepEqual(
    sorted(spec.components.schemas['LiveErrorCode']?.enum ?? []),
    sorted([...all(LIVE, /\berror\(\s*'([a-z_]+)'/g), ...all(LIVE, /\bcode: '([a-z_]+)'/g)]),
  );
});

test("every JSON property of the spec is camelCase (a standard's form fields, such as logout_token, keep their names)", () => {
  const found: string[] = [];
  const walk = (node: unknown, where: string) => {
    if (Array.isArray(node)) node.forEach((item, i) => walk(item, `${where}/${i}`));
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'application/x-www-form-urlencoded') continue;
        if (key === 'properties' && value && typeof value === 'object') {
          for (const name of Object.keys(value)) if (!/^[a-z][A-Za-z0-9]*$/.test(name)) found.push(`${where}: ${name}`);
        }
        walk(value, `${where}/${key}`);
      }
    }
  };
  walk(spec, '#');
  assert.deepEqual(found, []);
});

test("OpenAPI 3.2, so QUERY is an operation: /rpc/{function} describes every method the rpc feature answers", async () => {
  const { RPC_METHODS } = await import('../../rpc/src/function.ts');
  const document = spec as unknown as { openapi: string; paths: Record<string, Record<string, unknown>> };
  assert.equal(document.openapi, '3.2.0');
  assert.deepEqual(
    Object.keys(document.paths['/rpc/{function}']!).sort(),
    RPC_METHODS.map((m) => m.toLowerCase()).sort(),
  );
});
