import { getSystemErrorMap } from 'node:util';

import type { Span } from '@opentelemetry/api';

import { ApiError } from './errors.ts';
import type { Context } from './http/context.ts';
import { NO_CONNECTION } from './log.ts';
import { isFrameworks } from './public-routes.ts';

/** `@opentelemetry/api`, when the project has it (docs/deploy/opentelemetry.md). It does nothing until an SDK is started. */
let api: typeof import('@opentelemetry/api') | undefined;

/** Before anything is traced: optional, as for Better Auth. Not installed, each bundler has an error of its own. */
export async function loadOpenTelemetry(): Promise<void> {
  api ??= await import('@opentelemetry/api').catch(() => undefined);
}

/** What is done for OpenTelemetry changes nothing of what it looks at: an error here is nobody's. */
function quietly<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch {
    return undefined;
  }
}

/** Whose spans and metrics they are. */
const SCOPE = 'unobase';

interface Operation {
  span: string;
  kind: 'CLIENT' | 'CONSUMER';
  metric: string;
  /** The metric's bars, in seconds. */
  buckets: number[];
  attributes: Record<string, string>;
  /** The span's only: a metric counts each value apart. */
  details?: Record<string, number>;
  failure: (type: string) => Record<string, string>;
}

/** A call of a SQL function, in the names OpenTelemetry gives a database's. */
export function traceFunction<T>(name: string, work: () => Promise<T>): Promise<T> {
  return traced(
    {
      span: name,
      kind: 'CLIENT',
      metric: 'db.client.operation.duration',
      buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10],
      attributes: { 'db.system.name': 'postgresql', 'db.stored_procedure.name': name },
      failure: (type) => ({ 'error.type': type, ...(/^[0-9A-Z]{5}$/.test(type) && { 'db.response.status_code': type }) }),
    },
    work,
  );
}

/** An attempt of a job. The names are Unobase's: OpenTelemetry's for queues still change. */
export function traceJob<T>({ kind, id, attempt }: { kind: string; id: number; attempt: number }, work: () => Promise<T>): Promise<T> {
  return traced(
    {
      span: `job ${kind}`,
      kind: 'CONSUMER',
      metric: 'unobase.job.duration',
      buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300, 600],
      attributes: { 'unobase.job.kind': kind },
      details: { 'unobase.job.id': id, 'unobase.job.attempt': attempt },
      failure: (type) => ({ 'error.type': type }),
    },
    work,
  );
}

const histograms = new Map<string, { record(seconds: number, attributes: Record<string, string>): void }>();

function histogramOf({ metric, buckets }: Operation) {
  let histogram = histograms.get(metric);
  if (!histogram) {
    histogram = api!.metrics.getMeter(SCOPE).createHistogram(metric, { unit: 's', advice: { explicitBucketBoundaries: buckets } });
    histograms.set(metric, histogram);
  }
  return histogram;
}

async function traced<T>(operation: Operation, work: () => Promise<T>): Promise<T> {
  if (!api) return work();
  const { context, SpanKind, SpanStatusCode, trace } = api;
  const { attributes, details } = operation;
  const span = quietly(() =>
    trace.getTracer(SCOPE).startSpan(operation.span, { kind: SpanKind[operation.kind], attributes: { ...attributes, ...details } }),
  );
  const began = performance.now();
  let failure: Record<string, string> = {};
  try {
    return await (span ? context.with(trace.setSpan(context.active(), span), work) : work());
  } catch (e) {
    failure = operation.failure(errorType(e));
    quietly(() => span?.setAttributes(failure));
    quietly(() => span?.setStatus({ code: SpanStatusCode.ERROR }));
    recordError(span, e);
    throw e;
  } finally {
    quietly(() => span?.end());
    quietly(() => histogramOf(operation).record((performance.now() - began) / 1000, { ...attributes, ...failure }));
  }
}

/** Node's codes and postgres.js'. Another one may be any text, and each would be counted apart. */
const KNOWN_CODES = new Set([...NO_CONNECTION, 'ENOTFOUND', ...[...getSystemErrorMap().values()].map(([name]) => name)]);

/** Few values, to count by: a SQLSTATE or another known code (`ECONNREFUSED`), a status (`499`: the caller left), or the error's class. */
function errorType(e: unknown): string {
  return (
    quietly(() => {
      if (e instanceof ApiError) return String(e.status);
      const { code, name } = (e ?? {}) as { code?: unknown; name?: unknown };
      if (typeof code !== 'string') return undefined;
      return KNOWN_CODES.has(code) || (name === 'PostgresError' && /^[0-9A-Z]{5}$/.test(code)) ? code : undefined;
    }) ?? className(e)
  );
}

/** The class the code gives the error, not a name it was given: any value can be thrown. */
function className(e: unknown): string {
  const name = quietly(() => (e instanceof Error ? (Object.getPrototypeOf(e) as Error).constructor.name : undefined));
  return typeof name === 'string' && /^[\w$]{1,64}$/.test(name) ? name : '_OTHER';
}

/** An error on a span: its class and where in the code. Not its message, which may hold a value: the log has it. */
function recordError(span: Span | undefined, e: unknown): void {
  quietly(() => {
    if (!(e instanceof Error)) return;
    const { message, stack = '' } = e;
    // Without the message, whose lines may look like the others.
    const frames = stack.replace(message, () => '').split('\n').filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line));
    span?.addEvent('exception', { 'exception.type': className(e), 'exception.stacktrace': [className(e), ...frames].join('\n') });
  });
}

/** A number asked for each time the metrics are sent. Returns how to stop. */
export function observe(metric: string, unit: string, description: string, read: () => Promise<number>): () => void {
  if (!api) return () => {};
  const gauge = api.metrics.getMeter(SCOPE).createObservableGauge(metric, { unit, description });
  // Without a database there is no number: what needs it says so in the log.
  const callback = (result: { observe(value: number): void }) =>
    read().then((value) => result.observe(value), () => {});
  gauge.addCallback(callback);
  return () => gauge.removeCallback(callback);
}

/**
 * What OpenTelemetry has of the request in progress: its HTTP instrumentation's span, with its route, where Hono's and
 * Express' write it (`getRPCMetadata()` of @opentelemetry/core). The active span may be another one, inside it: Express'
 * instrumentation has one for each middleware, and Unobase is one.
 */
function requestInProgress({ context, createContextKey, trace }: NonNullable<typeof api>) {
  const http = context.active().getValue(createContextKey('OpenTelemetry SDK Context Key RPC_METADATA')) as { span?: Span; route?: string } | undefined;
  const active = trace.getActiveSpan();
  return { http, span: http?.span ?? active, spans: new Set([http?.span, active].filter((span) => span !== undefined)) };
}

/**
 * No secret of an address of the framework's in what is recorded, which goes to another service. The link of an email logs
 * in with it (`/api/auth/verify-email?token=…`), and a temporary link has the file. As soon as the request comes: its span
 * ends without an answer when the caller leaves.
 */
export function hideAddress(request: Request): void {
  if (!api) return;
  const found = api;
  quietly(() => {
    const { origin, pathname, search } = new URL(request.url);
    if (isFrameworks(pathname)) hide(requestInProgress(found).spans, origin, pathname, search);
  });
}

/** The request's number, on its span: from the number to its trace. */
export function numberRequest(id: string): void {
  if (!api) return;
  const found = api;
  quietly(() => requestInProgress(found).span?.setAttribute('unobase.request.id', id));
}

function hide(spans: Iterable<Span>, origin: string, pathname: string, search: string): void {
  const path = pathname.startsWith('/api/auth/') ? '/api/auth/*' : pathname;
  const target = path + (search && '?REDACTED');
  // By the names of OpenTelemetry's packages, the older ones' too.
  const hidden = { 'url.path': path, 'url.query': search && 'REDACTED', 'url.full': origin + target, 'http.url': origin + target, 'http.target': target };
  for (const span of spans) {
    const recorded = (span as { attributes?: object }).attributes ?? hidden;
    for (const [name, value] of Object.entries(hidden)) if (name in recorded) span.setAttribute(name, value);
  }
}

/** The route of the request in progress, which the framework answered: its address isn't one (`/api/storage/files/:id`). */
export function describeRequest({ route, req }: Context): void {
  if (!api) return;
  const found = api;
  quietly(() => {
    const { http, spans } = requestInProgress(found);
    const { origin, pathname, search } = new URL(req.raw.url);
    hide(spans, origin, pathname, search);
    if (http && route) http.route = route;
  });
}

type ErrorHandler = (e: unknown, c: Context) => Response;

/** The error behind a 5xx, on the request in progress: its answer doesn't say it. */
export const recordingErrors = (answer: ErrorHandler): ErrorHandler => (e, c) => {
  const response = answer(e, c);
  const found = api;
  if (found && response.status >= 500) recordError(quietly(() => requestInProgress(found).span), e);
  return response;
};
