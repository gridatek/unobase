# Guide: what is slow and what fails, with OpenTelemetry

> A deployment guide ([deployment.md](README.md#guides)). Unobase has no monitoring of its own: it joins [OpenTelemetry](https://opentelemetry.io), the standard that Grafana, Datadog, Honeycomb, New Relic and others read.

In production, the log says that a call was slow or that a job failed. It doesn't say how often, since when, or what the call waited for. With OpenTelemetry in your backend, your monitoring service shows it: each request with the SQL function it called and the time it took, each job, and their numbers over time, on which you can set an alert.

There is nothing to set in Unobase, as with Better Auth: both see that OpenTelemetry is installed and started. Without it, nothing changes.

## 1. Install it

```bash
npm install @opentelemetry/api @opentelemetry/instrumentation @opentelemetry/auto-instrumentations-node
```

## 2. Start the backend with it

OpenTelemetry starts before your code, so it is in the command, not in `main.ts`:

```bash
node --experimental-loader=@opentelemetry/instrumentation/hook.mjs \
  --import @opentelemetry/auto-instrumentations-node/register \
  src/main.ts
```

The first option is [the one OpenTelemetry asks for](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/esm-support.md) with `import`: Node says at startup that it may change. **Without it you see the functions and the jobs, but usually not the requests.** In a container, write both in `CMD`.

## 3. Say where it goes

With OpenTelemetry's own variables, which your service gives you:

| Variable | Value |
|---|---|
| `OTEL_SERVICE_NAME` | Your backend's name in the service: `shop` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | The service's address |
| `OTEL_EXPORTER_OTLP_HEADERS` | Its key, usually `authorization=…`: a secret |

To look at it without a service, on your machine, it can write to the terminal: `OTEL_TRACES_EXPORTER=console` and `OTEL_METRICS_EXPORTER=console`.

What is measured is sent once a minute, and the rest when the backend stops with `SIGTERM`.

## What you see

**A trace for each request,** named by its route, `POST /api/rpc/create_project`, with what it did inside:

- **`fn.create_project`:** the SQL function, whether the app called it or your code (`ub.db.fn`). Its time includes the wait for a connection to the database.
- **Better Auth's work,** for the logins and the sessions.
- **What your code calls** with `fetch`: another API, S3. The packages of step 1 see it by themselves.

**From a user to their trace:** the request has its number in `unobase.request.id`, the same as in the answer and in the log ([`requestId`](../get-started/backend.md#the-error-a-user-tells-you-about-requestid)).

**A trace for each job,** `job send_email`: one for each attempt, with what its handler did.

**Numbers over time:**

| Metric | What it counts | By |
|---|---|---|
| `http.server.request.duration` | The requests, in seconds | `http.route`, `http.response.status_code` |
| `db.client.operation.duration` | The calls of your SQL functions, in seconds | `db.stored_procedure.name`, and `error.type` for those that failed |
| `unobase.job.duration` | The attempts of the jobs, in seconds | `unobase.job.kind`, and `error.type` for those that failed |
| `unobase.jobs.waiting` | The jobs that are due and nobody runs. Every instance gives the same number: take the largest, not the sum | |

`error.type` is PostgreSQL's code (`23505`: a value already there), one of the system's or the connection's (`ECONNREFUSED`), or the error's class (`TypeError`), never a code of your own. `499`: the app left before the answer.

The names are the standard's, so your service's ready-made pages know them. Those of the jobs are Unobase's: the standard's for queues still change.

## Three alerts to start with

- **Bugs:** requests with a status of `500` or more. An error your function raises on purpose (`RAISE EXCEPTION`) is a `400`.
- **Emails or other jobs that fail:** `unobase.job.duration` with an `error.type`.
- **Jobs that pile up:** `unobase.jobs.waiting` above 0 for more than a few minutes. The workers don't follow, or no backend has a handler for them.

## What is sent to the service

- **Never what an address carries:** for the requests Unobase answers, what follows the `?` is `REDACTED`, and the path under `/api/auth` is left out. The link of an email logs in with it. With `@fastify/otel` beside the packages above, do it in its `requestHook`: it keeps the address in a span of its own, which Unobase can't reach.
- **Your own routes** are recorded by OpenTelemetry, as they are. If one takes a secret in its address, [redact it](https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-instrumentation-http#http-instrumentation-options) (`redactedQueryParamsServer`).
- **What your backend calls** is recorded by OpenTelemetry with its address, without the passwords and signatures it knows: another API's, and, with [push notifications](../features/push.md), each device's at its push service. That address alone lets nobody write to the device: it takes your private key.
- **An error without its message,** which may hold a value: `invalid input syntax for type integer: "abc"`. The functions' and the jobs' errors have their code, their class and where they happened. The message is in your log. To send one of a job, record it in its handler: `trace.getActiveSpan()?.recordException(error)`, of `@opentelemetry/api`. Better Auth and OpenTelemetry's own packages send the messages of theirs.
- **The caller's IP address and browser** are recorded by OpenTelemetry, on each request.
- **Not sent:** the bodies, the arguments of the functions, the payloads of the jobs, which user is calling.
