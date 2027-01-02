/**
 * What OpenTelemetry sees of a backend (docs/deploy/opentelemetry.md): the routes' names, the SQL functions, the jobs.
 * A real server with OpenTelemetry's own SDK, on PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { getRequestListener } from '@hono/node-server';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { InMemorySpanExporter, type ReadableSpan, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { auth } from '@unobase/auth';
import { mountUnobase } from '@unobase/hono';
import { jobs, NoRetry } from '@unobase/jobs';
import { rpc } from '@unobase/rpc';
import { type Database, listenHttp, type RunningServer, start, startDatabase } from '@unobase/testing';
import { Hono } from 'hono';

const spans = new InMemorySpanExporter();
const measures = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const reader = new PeriodicExportingMetricReader({ exporter: measures, exportIntervalMillis: 3_600_000 });
/** A project's own processor that fails, on Unobase's spans. */
let brokenProcessor = false;
const failIfBroken = ({ instrumentationScope }: ReadableSpan) => {
  if (brokenProcessor && instrumentationScope.name === 'unobase') throw new Error('The processor is broken');
};
const sdk = new NodeSDK({
  serviceName: 'test',
  spanProcessors: [
    new SimpleSpanProcessor({ exporter: spans }),
    { onStart: () => {}, onEnd: failIfBroken, forceFlush: async () => {}, shutdown: async () => {} },
  ],
  metricReaders: [reader],
  instrumentations: [new HttpInstrumentation({ disableOutgoingRequestInstrumentation: true })],
});

let db: Database;
let server: RunningServer;

before(async () => {
  sdk.start();
  // What the loader hook of the guide does for `import 'node:http'`: OpenTelemetry sees the module once it is started.
  createRequire(import.meta.url)('node:http');
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE FUNCTION fn.total(n integer DEFAULT 1) RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 10 / n $$;
    COMMENT ON FUNCTION fn.total(integer) IS '@public';
    CREATE FUNCTION fn.slow(word text) RETURNS void STABLE LANGUAGE sql AS $$ SELECT pg_sleep(1) $$;
    COMMENT ON FUNCTION fn.slow(text) IS E'@public\\n@method get';
    CREATE FUNCTION ub.job_tidy(payload jsonb) RETURNS void LANGUAGE sql AS $$ SELECT $$;`);
  server = await start({
    env: db.env(),
    features: [
      auth(),
      rpc(),
      jobs({
        handlers: {
          report: () => trace.getTracer('app').startActiveSpan('write the report', async (span) => span.end()),
          broken: () => {
            throw new TypeError('No paper');
          },
          textless: () => Promise.reject(Object.create(null)),
          coded: () => {
            throw Object.assign(new Error('For my-secret\n    at my-secret (my-secret.ts:1:1)'), { code: 'my-secret' });
          },
          offline: () => {
            throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:25'), { code: 'ECONNREFUSED' });
          },
          unreadable: () => {
            throw Object.defineProperty(new NoRetry('Stop'), 'code', {
              get: () => {
                throw new Error('Not readable');
              },
            });
          },
        },
      }),
    ],
    publicRoutes: ['/shop/total'],
    configure: (app, ub) => {
      app.get('/shop/total', async (c) => c.json(await ub.db.fn['total']!({ n: 5 })));
    },
  });
});

after(async () => {
  await server?.close();
  await db?.stop();
  await sdk.shutdown();
});

beforeEach(() => spans.reset());

const url = (path: string) => `http://localhost:${server.port}${path}`;
const call = (n: number) => fetch(url('/api/rpc/total'), { method: 'POST', body: JSON.stringify({ n }) });

/** The span of this name, once it has ended: the request's ends after its answer. */
async function span(name: string): Promise<ReadableSpan> {
  for (const end = Date.now() + 5000; Date.now() < end; await sleep(20)) {
    const found = spans.getFinishedSpans().find((one) => one.name === name);
    if (found) return found;
  }
  return assert.fail(`no ${name}, only: ${spans.getFinishedSpans().map((one) => one.name).join(', ')}`);
}

/** The values of a metric: how many times (or the gauge's number), by its attributes. */
async function measured(name: string): Promise<{ attributes: Record<string, unknown>; value: number }[]> {
  measures.reset();
  await reader.forceFlush();
  const metric = measures
    .getMetrics()
    .flatMap((one) => one.scopeMetrics)
    .flatMap((one) => one.metrics)
    .find((one) => one.descriptor.name === name);
  return (metric?.dataPoints ?? []).map(({ attributes, value }) => ({
    attributes,
    value: typeof value === 'number' ? value : value.count,
  }));
}

/** All that was sent of the spans. */
const sent = () => JSON.stringify(spans.getFinishedSpans().map(({ name, attributes, status, events }) => [name, attributes, status, events]));

const count = async (name: string, attributes: Record<string, unknown>) =>
  (await measured(name)).find((one) => Object.entries(attributes).every(([key, value]) => one.attributes[key] === value))?.value ?? 0;

test('a call: the request has the function\'s name, and the function its own time in the same trace', async () => {
  assert.equal(await (await call(2)).json(), 5);
  const request = await span('POST /api/rpc/total');
  assert.equal(request.attributes['http.route'], '/api/rpc/total');
  const fn = await span('fn.total');
  assert.deepEqual([fn.kind, fn.attributes], [SpanKind.CLIENT, { 'db.system.name': 'postgresql', 'db.stored_procedure.name': 'fn.total' }]);
  assert.equal(fn.parentSpanContext?.spanId, request.spanContext().spanId);
  assert.equal(fn.status.code, SpanStatusCode.UNSET);
  assert.ok((await count('db.client.operation.duration', { 'db.stored_procedure.name': 'fn.total', 'error.type': undefined })) > 0);
  assert.ok((await count('http.server.request.duration', { 'http.route': '/api/rpc/total', 'http.response.status_code': 200 })) > 0);
});

test("the request's number leads to its trace", async () => {
  const response = await call(2);
  assert.equal((await span('POST /api/rpc/total')).attributes['unobase.request.id'], response.headers.get('X-Request-Id'));
  spans.reset();
  await fetch(url('/shop/total'), { headers: { 'X-Request-Id': 'from-the-proxy' } });
  assert.ok(spans.getFinishedSpans().concat(await span('GET')).some((one) => one.attributes['unobase.request.id'] === 'from-the-proxy'));
});

test('ub.db.fn in a route of the project: the function too', async () => {
  assert.equal(await (await fetch(url('/shop/total'))).json(), 2);
  assert.equal((await span('fn.total')).attributes['db.stored_procedure.name'], 'fn.total');
});

test('a function that fails: its SQLSTATE, and the error on the request when it is a bug', async () => {
  assert.equal((await call(0)).status, 500);
  const fn = await span('fn.total');
  assert.equal(fn.status.code, SpanStatusCode.ERROR);
  assert.deepEqual([fn.attributes['error.type'], fn.attributes['db.response.status_code']], ['22012', '22012']);
  const request = await span('POST /api/rpc/total');
  for (const { events, status } of [fn, request]) {
    assert.equal(events[0]?.name, 'exception');
    assert.equal(events[0].attributes?.['exception.type'], 'PostgresError');
    assert.match(String(events[0].attributes?.['exception.stacktrace']), /^PostgresError\n +at .+:\d+:\d+/);
    assert.equal(status.message, undefined);
  }
  assert.equal(await count('db.client.operation.duration', { 'db.stored_procedure.name': 'fn.total', 'error.type': '22012' }), 1);
});

test('a name anyone may invent is not one of the routes', async () => {
  await fetch(url('/api/rpc/nothing-here'), { method: 'POST' });
  assert.equal((await span('POST /api/rpc/:name')).events.length, 0);
  await fetch(url('/nothing/here'));
  assert.equal((await span('GET')).attributes['http.route'], undefined);
  await fetch(url('/api/health'));
  await span('GET /api/health');
});

test('what the address of a request may hold is left out: the token of a login link, an argument', async () => {
  for (const path of ['/api/auth/verify-email?token=my-secret', '/api/auth/reset-password/my-secret?callbackURL=/x', '/api/rpc/total?n=my-secret']) {
    spans.reset();
    await fetch(url(path), { redirect: 'manual' });
    const request = await span(path.startsWith('/api/auth/') ? 'GET /api/auth/*' : 'GET /api/rpc/total');
    assert.equal(request.attributes['url.query'], 'REDACTED');
    assert.doesNotMatch(JSON.stringify(spans.getFinishedSpans().map((one) => [one.name, one.attributes])), /my-secret/, path);
  }
});

test('in the span of another package too, around Unobase’s work: Hono’s own (@hono/otel) has the whole address', async () => {
  const app = new Hono();
  app.use((c, next) =>
    trace.getTracer('@hono/otel').startActiveSpan('hono', { attributes: { 'url.full': c.req.url } }, async (one) => {
      await next();
      one.end();
    }),
  );
  const ub = await mountUnobase(app, { settings: db.env(), features: [auth()] });
  const own = await listenHttp(createServer(getRequestListener(app.fetch)), ub);
  try {
    await fetch(`http://localhost:${own.port}/api/auth/verify-email?token=my-secret`, { redirect: 'manual' });
    assert.match(String((await span('hono')).attributes['url.full']), /^http:\/\/localhost:\d+\/api\/auth\/\*\?REDACTED$/);
    await span('GET /api/auth/*');
    assert.doesNotMatch(sent(), /my-secret/);
  } finally {
    await own.close();
  }
});

test('an error is told without its message, which may hold a value: the backend’s log has it', async () => {
  const wrong = await fetch(url('/api/rpc/total'), { method: 'POST', body: '{"n": "my-secret"}' });
  assert.match(((await wrong.json()) as { message: string }).message, /my-secret/);
  assert.equal((await span('fn.total')).attributes['error.type'], '22P02');
  await db.owner`SELECT ub.enqueue_job('coded', max_attempts => 1), ub.enqueue_job('offline', max_attempts => 1)`;
  // A code is a label of the numbers: only those that are known, not any text.
  assert.equal((await span('job coded')).attributes['error.type'], 'Error');
  assert.equal((await span('job offline')).attributes['error.type'], 'ECONNREFUSED');
  assert.doesNotMatch(sent(), /my-secret|10\.0\.0\.1/);
  assert.doesNotMatch(JSON.stringify(await measured('unobase.job.duration')), /my-secret/);
});

test('a caller who leaves before the answer: what their address holds is left out too', async () => {
  await assert.rejects(fetch(url('/api/rpc/slow?word=my-secret'), { signal: AbortSignal.timeout(300) }));
  for (let i = 0; i < 100 && !/"url.path":"\/api\/rpc\/slow"/.test(sent()); i++) await sleep(20);
  assert.match(sent(), /"url.query":"REDACTED"/);
  assert.doesNotMatch(sent(), /my-secret/);
});

test('OpenTelemetry changes nothing of what it looks at: an error that can’t be read, a processor that fails', async () => {
  await db.owner`SELECT ub.enqueue_job('unreadable', max_attempts => 3)`;
  assert.equal((await span('job unreadable')).status.code, SpanStatusCode.ERROR);
  const job = async (kind: string) => {
    for (let i = 0; i < 100; i++, await sleep(20)) {
      const [row] = await db.owner`SELECT status, attempts, last_error FROM ub.jobs WHERE kind = ${kind} AND status IN ('done', 'failed') ORDER BY id DESC`;
      if (row) return { ...row };
    }
    return assert.fail(`the ${kind} job didn't end`);
  };
  // As NoRetry says, at the first attempt.
  assert.deepEqual([(await job('unreadable'))['status'], (await job('unreadable'))['attempts']], ['failed', 1]);

  await db.owner`DELETE FROM ub.jobs`;
  brokenProcessor = true;
  try {
    assert.equal(await (await call(5)).json(), 2);
    assert.equal((await call(0)).status, 500);
    await db.owner`SELECT ub.enqueue_job('tidy')`;
    assert.equal((await job('tidy'))['status'], 'done');
  } finally {
    brokenProcessor = false;
  }
});

test('jobs: a trace for each, what its handler does inside; how long they take, and which fail', async () => {
  await db.owner`SELECT ub.enqueue_job('report'), ub.enqueue_job('tidy'), ub.enqueue_job('broken', max_attempts => 1),
    ub.enqueue_job('textless', max_attempts => 1)`;
  const report = await span('job report');
  assert.deepEqual([report.kind, report.attributes['unobase.job.kind'], report.attributes['unobase.job.attempt']], [SpanKind.CONSUMER, 'report', 1]);
  assert.equal((await span('write the report')).parentSpanContext?.spanId, report.spanContext().spanId);
  assert.equal((await span('job tidy')).status.code, SpanStatusCode.UNSET);
  const broken = await span('job broken');
  assert.deepEqual([broken.status.code, broken.attributes['error.type']], [SpanStatusCode.ERROR, 'TypeError']);
  assert.equal(broken.events[0]?.attributes?.['exception.type'], 'TypeError');
  assert.match(String(broken.events[0]?.attributes?.['exception.stacktrace']), /opentelemetry\.it\.ts/);
  assert.equal((await span('job textless')).attributes['error.type'], '_OTHER');
  assert.equal(await count('unobase.job.duration', { 'unobase.job.kind': 'report', 'error.type': undefined }), 1);
  assert.equal(await count('unobase.job.duration', { 'unobase.job.kind': 'broken', 'error.type': 'TypeError' }), 1);
});

test('how many jobs wait: those due that nobody runs, not the ones for later', async () => {
  assert.deepEqual(await measured('unobase.jobs.waiting'), [{ attributes: {}, value: 0 }]);
  await db.owner`SELECT ub.enqueue_job('unknown'), ub.enqueue_job('unknown'), ub.enqueue_job('unknown', run_at => now() + interval '1 hour')`;
  assert.deepEqual(await measured('unobase.jobs.waiting'), [{ attributes: {}, value: 2 }]);
});
