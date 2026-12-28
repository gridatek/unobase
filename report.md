# Unobase framework review · 28 December 2026

Reviewed [`main` at c060b3d4](https://github.com/gridatek/unobase/tree/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages) on Windows with Node 26.5.0. All 17 packages were in scope, including the SQL shipped by core and OpenAPI. This was a targeted correctness and maintainability review. I followed lifecycle, concurrency, error handling and configuration paths across package boundaries. The findings describe the baseline before the fixes in this branch.

## Implementation in [PR #269](https://github.com/gridatek/unobase/pull/269)

The numbered findings below describe the original behavior. The links in this table point to regression coverage on this branch. The source links in the findings stay pinned to the reviewed commit.

| Findings | What changed | Regression coverage |
| --- | --- | --- |
| 1, 2, 9 | A failed join releases its subscription. A successful join acknowledges messages delivered while presence loads. Tracking waits for an earlier removal of the same member. | [Saved delivery](framework/packages/realtime/test/saved.it.ts) and [presence](framework/packages/realtime/test/presence.test.ts) |
| 3, 4 | Bulk retry rechecks the job status. The worker records an error even when a thrown value cannot be converted to text. | [Admin](framework/packages/admin/test/admin.it.ts) and [jobs](framework/packages/jobs/test/jobs.it.ts) |
| 5 | CORS preserves the fields that private downloads already list in `Vary`. | [Shared adapter tests](framework/packages/testing/src/frameworks.ts) |
| 6, 11, 12 | Core and the CLI share boolean parsing, migration versions and seed folders. Nx finds nested and dotted frontend settings in project and environment files. | [Backend config](framework/packages/cli/test/backend-config.test.ts), [migrations](framework/packages/cli/test/files.test.ts) and [Nx](framework/packages/nx/test/plugin.test.ts) |
| 7, 8, 15 | Each backend owns its resources. RPC keeps its registry open through request draining. The test server closes the runtime even if stopping fails. | [Feature lifecycle](framework/packages/core/test/features.it.ts) and [test server](framework/packages/core/test/runtime.test.ts) |
| 10, 14 | The SDK rejects GET arguments that would lose information and expires idle sessions without a refresh token. | [RPC arguments](framework/packages/client/test/rpc.test.ts) and [sessions](framework/packages/client/test/external.test.ts) |
| 13 | OpenAPI allows anonymous calls when the backend has no session provider. | [OpenAPI](framework/packages/openapi/test/openapi.it.ts) |

**SDK compatibility** · When an RPC argument is `null`, an array containing `null`, or `[""]`, use QUERY or POST if the function allows it. The SDK now rejects these GET calls with a `TypeError`. Omitting an argument with `undefined` and passing an empty array still work.

## Fix first

### 1. A retried realtime join loses its resume position

[realtime/connections.ts 380–412](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/realtime/src/connections.ts#L380-L412) · [client/realtime.ts 443–456](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/client/src/realtime.ts#L443-L456)

The server registers the subscription before loading presence. The catch that undoes a failed join ends before the presence query. When that query failed once, the automatic retry found the existing channel, skipped subscription and returned a successful `joined` with no position. I dropped the socket, published one saved event during the gap and observed **zero deliveries** on reconnect. The client had no cursor to replay from.

**Fix** · Include the presence read in join cleanup. On failure, remove the incomplete registration, then let retry subscribe again. Test that every successful retry has a position and replays the gap once.

### 2. A late join acknowledgement rewinds delivery

[realtime/connections.ts 390–412](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/realtime/src/connections.ts#L390-L412) · [client/realtime.ts 437–452](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/client/src/realtime.ts#L437-L452)

I held the presence lookup after subscription and published one event. The SDK saw message `737-1`, then `joined` with the older `737-0`, then the same message after reconnect. The acknowledgement overwrote a newer position the client had already accepted. A counter or notification handler would run twice.

**Fix** · Acknowledge the last position actually delivered during this join, including events sent while awaiting presence. Keep the resume position scoped to this subscription so a legitimate database restore can still move it backwards.

### 3. Bulk retry can requeue a completed job

[admin/routes.ts 163–185](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/admin/src/routes.ts#L163-L185)

Bulk retry checks `failed` in the candidate subquery. The outer update checks only the ID. I paused the bulk statement in a disposable PostgreSQL database, retried that job individually, claimed and finished it, then released the bulk statement. It reported one retry and reset the job from `done` to `pending` with zero attempts. A worker could repeat an external action such as sending an email.

**Fix** · Recheck `status = 'failed'` on the outer update, as the single-job handler already does. Test overlapping individual and bulk retries. Once another worker finishes the job, the bulk operation should report zero changes.

### 4. A job handler's rejection can escape the worker

[jobs/worker.ts 245–250](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/jobs/src/worker.ts#L245-L250) · [failure handling](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/jobs/src/worker.ts#L278-L289) · [error formatting](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/jobs/src/worker.ts#L329-L338)

I had a test handler reject with a validation dictionary created with `Object.create(null)`. Converting it to text threw a TypeError. The process emitted an unhandled rejection. The job still showed `running` with no error until lease recovery. The test observed the rejection to keep the process alive. The risk is higher than a misleading log because this can terminate a Node worker.

**Fix** · Make conversion of any thrown value safe. Use a single fallback message if formatting fails, bound nested aggregate errors, and observe unexpected failures at the detached task boundary. Test that this job reaches `failed` with one attempt allowed and the worker can take another job.

## Other reproducible findings

### Correctness and lifecycle

5. **CORS changes how private storage responses vary.** [storage/routes.ts 104–123](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/storage/src/routes.ts#L104-L123) sets `Vary: Cookie, Authorization`. [Core's header merge](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/core/src/http/context.ts#L260-L268) replaces it with `Origin` whenever CORS middleware runs. I saw the change on an HTTP 200 response using the real router and a stub file list. `Cache-Control: private` remains. Merge the three field names using the same deduplication rule as [project responses](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/core/src/request.ts#L46-L59).

6. **The CLI changes valid booleans.** [backend-config.ts 128–137](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/cli/src/backend-config.ts#L128-L137) writes `storage.s3.path-style: True` and `TRUE` as `false`. A typo becomes `false` too. [Core](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/core/src/config.ts#L335-L340) accepts mixed case and rejects typos. Normalize and validate once, then serialize. Preserve unresolved placeholders.

7. **One server can close another server's resources.** I reused `[rpc()]` across two development backends, closed A, and watched B's next registry refresh fail with HTTP 503. [RPC](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/rpc/src/feature.ts#L22-L50) captures its connection in a variable shared by both setups. [Realtime](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/realtime/src/feature.ts#L23-L54) and [storage](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/storage/src/feature.ts#L20-L44) have the same ownership pattern by inspection. Keep runtime resources on the backend, or key them by backend. Only RPC was exercised with two servers.

8. **Development shutdown breaks an active request.** [RPC](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/rpc/src/feature.ts#L28-L50) ends its registry connection in `stop()`. An existing route waited past the one-second registry interval, called `ub.db.fn`, then got 503. Release this connection in `close()`, when requests have drained, as [the lifecycle contract](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/core/src/backend.ts#L89-L92) specifies. Production uses a different connection path.

9. **A late presence deletion can undo a newer status.** [Presence.hide](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/realtime/src/presence.ts#L92-L97) starts deletion and returns. With a delayed PostgreSQL deletion, a quick untrack and track produced `writing → reading → left`. The user was still reading and PostgreSQL listed zero members. Order removals and writes for the same channel and connection. Preserve parallelism across unrelated connections.

10. **GET can change RPC argument values.** The [SDK](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/client/src/client.ts#L281-L291) and [server](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/rpc/src/routes.ts#L112-L126) encode both `[]` and `[""]` as `?tags=`. With a real PostgreSQL function, GET returned `[]` for `[""]` and the SQL default for explicit `null`. POST preserved both. Reject ambiguous GET arguments with a message naming QUERY or POST when supported. Keep omission for `undefined`.

11. **Migration numbering can move backwards.** [The CLI](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/cli/src/files.ts#L34-L41) chose `V2` after `V1` and `V7_2`. [Core](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/core/src/migrations/scripts.ts#L51-L70) recognizes the latter as version 7.2 and [blocks lower pending versions](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/core/src/migrations/check.ts#L168-L175). Use the same version parser and choose the next whole number above the highest major part. Also check subfolders, which core already reads.

### Developer experience and cleanup

12. **Nx misses a valid frontend target.** [The plugin](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/nx/src/index.ts#L73-L84) looks for nested `frontend.config-dir` only. Core accepted the dotted YAML key and resolved the directory, while Nx omitted `frontend-config`. Use the same setting names and YAML scalar handling as the CLI. Cover nested, dotted and environment-specific settings.

13. **Generated API docs require login on an RPC-only backend.** A real request succeeded without a session, while [the generated operation](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/openapi/spec/openapi-functions.sql#L263-L265) required a session or bearer token. Pass the runtime's login requirement into [document generation](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/openapi/src/routes.ts#L30-L49), including backends without auth.

14. **An idle external client retains an expired token without refresh support.** In a fake-clock test of a restored browser session, expiration left `client.token` populated until the next request, which fired `onLoggedOut`. [The no-refresh branch](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/client/src/external.ts#L225-L232) returns early with no future check. Schedule a check at expiry when the server didn't issue a refresh token. This concerns client state only.

15. **Test shutdown can skip database cleanup.** In [listenHttp](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/testing/src/server.ts#L50-L55), a thrown `runtime.stop()` prevented `runtime.close()` from being called. Reproduced with a real HTTP server and a throwing test runtime. Use `finally` to await the server close and release runtime resources while keeping the shutdown error visible.

## Simplification in the same pass

- **One definition for migrations.** [Core](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/core/src/migrations/scripts.ts#L20-L33) and [the CLI](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/cli/src/tasks.ts#L456-L459) both decide which seed directories apply. Share a small function returning relative folder names, and join them for the current host or container at the call site. Reuse core's migration parser for finding 11.
- **Keep public names stable.** Internally, `joinReply` or `resume` is clearer than `place` in [the join handler](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/realtime/src/connections.ts#L380-L412). In [admin routes](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/admin/src/routes.ts#L130-L136), `jobFilters` and `retryFields` say what `chosen` and `again` return. Keep the SQL fragment and the route together.
- **Use one header merge rule.** Move the small case-insensitive list merge from [request.ts](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/core/src/request.ts#L55-L59) into a helper accessible to core responses and project responses. Run the existing [adapter contract](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/testing/src/frameworks.ts#L521-L548) with CORS and private downloads combined.
- **Keep the database and Node responsibilities clear.** PostgreSQL already claims jobs, compares leases and schedules work. Keep those guarantees there. Node runs the handler and reports outcomes. [Email](https://github.com/gridatek/unobase/blob/c060b3d48d3dafebbc0a7aa7d386e39a42fa09c8/framework/packages/email/src/mailer.ts#L78-L92) already follows that model. Avoid another scheduler or email retry abstraction.
- **Keep the adapter boundary.** Express and Nest use the Node bridge. Fastify and Hono have distinct lifecycle hooks. A shared behavior test is more useful here than another base adapter. Keep Better Auth responsible for its own endpoints and session reads. The Unobase-specific SQL user context and login-server integration still have separate purposes.

## Verification on the original commit

| Package | Unit passes | Integration passes | Focus |
| --- | ---: | ---: | --- |
| admin | — | 14 | Bulk and individual retries, overview and list queries |
| auth | 42 | 240 | Better Auth delegation, external sign-in, session lifecycle |
| cli | 63 | 21 | Configuration generation, migration discovery, type generation |
| client | 26 | — | RPC argument serialization, socket replay, expiration |
| core | 80 | 115 | Runtime lifecycle, HTTP headers, transactions, configuration and SQL |
| email | 2 | 15 | Job delivery, templates, expiration and retry policy |
| express | 5 | 23 | Middleware order, Node bridge, response handling |
| fastify | — | 21 | Request context and shutdown hooks |
| hono | 2 | 24 | Request context, error mapping and response headers |
| jobs | — | 47 | Worker rejection handling, claims, leases, retries and schedules |
| nestjs | 6 | 50 | Error conversion, adapters and shutdown |
| nx | 9 | — | Project inference, generators and conditional targets |
| openapi | — | 35 | Operation contracts, feature filtering and result checks |
| realtime | 1 | 76 | Join, saved replay, reconnect, presence and restoration |
| rpc | — | 20 | Function discovery, invocation and the registry connection |
| storage | — | 23 | Local and S3 flows, deletion queue and response headers |
| testing | — | — | Database and server lifecycle, shared adapter tests |
| **Total** | **236** | **724** | |

Numbers count tests in each package's own suite. The testing package also runs indirectly through the services and adapter suites. Type checking passed for all 17 packages. The first Nx run had two CLI output assertions fail because Node printed a warning about conflicting `NO_COLOR` and `FORCE_COLOR`. All 63 CLI unit tests passed directly. A fresh uncached Nx unit run with `NO_COLOR` unset passed as well.

### What the focused checks establish

These observations describe the reviewed commit. Some tests control timing by delaying one operation in a disposable database or interrupting a method in a test process. These are isolated reproductions. They do not measure production frequency.

| Test | Baseline | With a narrow in-memory change |
| --- | --- | --- |
| Join retry, then reconnect | Successful retry lacked a position. Missed one publish | Position present. Delivered once |
| Publish during the presence read | Delivered twice | Delivered once |
| Overlapping admin retries | Completed job reset to pending | Zero retried. Job stayed done |
| Unusual job rejection | Unhandled TypeError. Job still running | Failure recorded. No unhandled rejection |
| CORS and private files | Vary contained Origin alone | All three names present |
| Close one of two development servers | Other server returned 503 | Other server returned 200 |
| Drain a running RPC request | 503 | 200 |
| RPC-only docs | Operation required a session or bearer token | Operation also allowed an anonymous call |
| Test server stop throws | Runtime close skipped | Runtime close ran |

Controls were loaded only in individual processes. The complete suites exercised the original checkout. The experiments preceded the implementation commits.

### Separate browser issue from the example-app review

I reran the local sign-up and login flows for Shop, Helpdesk and Partner on Windows. Chromium completed all three. Playwright WebKit received HTTP 403 from the token endpoint in all three, as in the earlier example-app review. In the Shop flow, WebKit sent a cookie to the login server on a cross-origin request between localhost ports even when I explicitly set `credentials: 'omit'`. Chromium sent no cookie. The login server reported an invalid origin.

The explicit fetch option did not fix the issue, so I left it out of this PR. The server still checks the origin of requests that carry cookies. This remains open for Windows Playwright WebKit. I have not established whether it affects Safari or deployments on separate hosts.
