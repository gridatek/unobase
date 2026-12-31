/**
 * What OpenTelemetry records of an Express app (docs/deploy/opentelemetry.md): its own instrumentation has a span for each
 * middleware, Unobase's too, inside the request's. Needs Docker.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { SpanKind } from '@opentelemetry/api';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { type Database, listenHttp, startDatabase } from '@unobase/testing';
import express from 'express';

import { mountUnobase } from '../src/index.ts';

const spans = new InMemorySpanExporter();
const sdk = new NodeSDK({
  serviceName: 'test',
  spanProcessors: [new SimpleSpanProcessor({ exporter: spans })],
  metricReaders: [],
  instrumentations: [
    new HttpInstrumentation({
      disableOutgoingRequestInstrumentation: true,
      // As its older versions name what it records.
      requestHook: (span, request) => {
        if ('url' in request) span.setAttributes({ 'http.url': `http://localhost${request.url}`, 'http.target': request.url! });
      },
    }),
    new ExpressInstrumentation(),
  ],
});

let db: Database;
let server: Awaited<ReturnType<typeof listenHttp>>;

before(async () => {
  sdk.start();
  // What the loader hook of the guide does for `import`: OpenTelemetry sees the modules once it is started.
  for (const name of ['node:http', 'express']) createRequire(import.meta.url)(name);
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE FUNCTION fn.broken(word text) RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 / (length(word) - length(word)) $$;
    COMMENT ON FUNCTION fn.broken(text) IS E'@public\\n@method get';`);
  const app = express();
  const ub = await mountUnobase(app, { settings: db.env(), features: [auth(), rpc(), storage()] });
  server = await listenHttp(createServer(app), ub);
});

after(async () => {
  await server?.close();
  await db?.stop();
  await sdk.shutdown();
});

beforeEach(() => spans.reset());

/** Everything that was recorded, once the request's span has ended. */
async function recorded(path: string): Promise<{ request: string; all: string }> {
  await fetch(`http://localhost:${server.port}${path}`, { redirect: 'manual' });
  for (let i = 0; i < 200; i++, await sleep(20)) {
    const finished = spans.getFinishedSpans();
    const request = finished.find(({ kind }) => kind === SpanKind.SERVER);
    if (request) return { request: request.name, all: JSON.stringify(finished.map(({ name, attributes, status, events }) => [name, attributes, status, events])) };
  }
  return assert.fail('no span for the request');
}

test('what an address carries is in none of the spans: a login link, a temporary link to a file, an argument', async () => {
  for (const [path, name] of [
    ['/api/auth/verify-email?token=my-secret', 'GET /api/auth/*'],
    ['/api/auth/reset-password/my-secret?callbackURL=/x', 'GET /api/auth/*'],
    ['/api/storage/temporary/0b8f1c52-6a0e-4a43-9d55-0e8d2a1c7b11?until=1&signature=my-secret', 'GET /api/storage/temporary/:id'],
    ['/api/rpc/broken?word=my-secret', 'GET /api/rpc/broken'],
  ] as const) {
    spans.reset();
    const { request, all } = await recorded(path);
    assert.equal(request, name);
    assert.match(all, /middleware - /, 'Express has its own spans');
    assert.match(all, /REDACTED/);
    assert.doesNotMatch(all, /my-secret/, path);
  }
});

test('the error of a bug is on the request, not on the middleware', async () => {
  await recorded('/api/rpc/broken?word=x');
  const withError = spans.getFinishedSpans().filter(({ events }) => events.length > 0).map(({ name }) => name);
  assert.deepEqual(withError.sort(), ['GET /api/rpc/broken', 'fn.broken']);
});
