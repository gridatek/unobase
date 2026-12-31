import { ApiError } from './errors.ts';
import type { Context } from './http/context.ts';

/** `@opentelemetry/api`, when the project has it (docs/deploy/opentelemetry.md). It does nothing until an SDK is started. */
let api: typeof import('@opentelemetry/api') | undefined;

/** Before anything is traced: optional, as for Better Auth. Not installed, each bundler has an error of its own. */
export async function loadOpenTelemetry(): Promise<void> {
  api ??= await import('@opentelemetry/api').catch(() => undefined);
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

async function traced<T>(operation: Operation, work: () => Promise<T>): Promise<T> {
  if (!api) return work();
  const { metrics, SpanKind, SpanStatusCode, trace } = api;
  const { span: name, metric, buckets, attributes, details } = operation;
  let histogram = histograms.get(metric);
  if (!histogram) {
    histogram = metrics.getMeter(SCOPE).createHistogram(metric, { unit: 's', advice: { explicitBucketBoundaries: buckets } });
    histograms.set(metric, histogram);
  }
  const options = { kind: SpanKind[operation.kind], attributes: { ...attributes, ...details } };
  return trace.getTracer(SCOPE).startActiveSpan(name, options, async (span) => {
    const began = performance.now();
    let failure: Record<string, string> = {};
    try {
      return await work();
    } catch (e) {
      failure = operation.failure(errorType(e));
      span.setAttributes(failure);
      // A handler can throw any value, even one without a text.
      if (e instanceof Error) span.recordException(e);
      span.setStatus({ code: SpanStatusCode.ERROR, ...(e instanceof Error && { message: e.message }) });
      throw e;
    } finally {
      span.end();
      histogram.record((performance.now() - began) / 1000, { ...attributes, ...failure });
    }
  });
}

/** Few values, to count by: a SQLSTATE or another code (`ECONNREFUSED`), a status (`499`: the caller left), or the error's class. */
function errorType(e: unknown): string {
  if (e instanceof ApiError) return String(e.status);
  const code = (e as { code?: unknown } | null | undefined)?.code;
  if (typeof code === 'string' && code !== '') return code;
  return e instanceof Error ? e.constructor.name : '_OTHER';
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
 * The request in progress, which the framework answered, for OpenTelemetry's HTTP instrumentation: the route, as its
 * address isn't one (`/api/storage/files/:id`), and no secret of its address. The link of an email logs in with it
 * (`/api/auth/verify-email?token=…`), and what is recorded goes to another service.
 */
export function describeRequest({ route, req }: Context): void {
  if (!api) return;
  const span = api.trace.getActiveSpan();
  if (req.raw.url.includes('?')) span?.setAttribute('url.query', 'REDACTED');
  if (!route) return;
  if (route.endsWith('*')) span?.setAttribute('url.path', route);
  // Where it reads the route, as Hono's and Express' instrumentations write it (`getRPCMetadata()` of @opentelemetry/core).
  const key = api.createContextKey('OpenTelemetry SDK Context Key RPC_METADATA');
  const request = api.context.active().getValue(key) as { route?: string } | undefined;
  if (request) request.route = route;
}

type ErrorHandler = (e: unknown, c: Context) => Response;

/** The error behind a 5xx, on the request in progress: its answer doesn't say it. */
export const recordingErrors = (answer: ErrorHandler): ErrorHandler => (e, c) => {
  const response = answer(e, c);
  if (response.status >= 500) api?.trace.getActiveSpan()?.recordException(e as Error);
  return response;
};
