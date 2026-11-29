# Runtime conventions (Story 1.2)

Config, logging, correlation id, health and shutdown for CAP-1, CAP-2 and CAP-7 to CAP-10 (AD-24, AD-25).

## Config

All variables are required. There are no defaults in code. Values outside the schema fail boot.

| Variable | Runnable | Schema |
|---|---|---|
| `APP_ENV` | both | `local \| dev` |
| `LOG_LEVEL` | both | `error \| warn \| info \| debug` |
| `PORT` | api | integer 1–65535 |
| `HEALTH_PORT` | worker | integer 1–65535 |

- Each runnable parses `process.env` once at boot. On failure it writes the zod issues naming each bad variable to stderr and exits with code 1 before Nest starts listening.
- Local: `node --env-file=.env` in the start scripts. A committed `apps/wallet-api/.env.example` lists every variable. Tests set env explicitly and never read `.env`.
- Story 1.3 adds `DATABASE_URL` and later stories add their own variables to the same schema.

## Config spike

Build both versions behind the same variables, then keep one:

| Option | What it is |
|---|---|
| A: hand-rolled | A `platform` provider runs the zod parse and exposes the typed result through a DI token |
| B: `@nestjs/config` | `ConfigModule.forRoot({ validate })` calls the same zod schema, and code reads values with `ConfigService` |

Compare them on these criteria:
- Typing at the call site.
- How the boot failure message reads.
- Effort to set env in tests.
- Worker and api sharing one schema.
- Lines of glue code.

`docs/config-loading.md` records the result, in the style of `docs/openapi-from-zod.md`. The losing version is deleted.

## Correlation id

- A middleware reads `traceparent` (`00-<32 hex trace-id>-<16 hex parent-id>-<2 hex flags>`). Valid: `correlationId` = trace-id. Missing or malformed: it generates a new random trace-id.
- The id is stored in Node `AsyncLocalStorage` for the request's async scope. The logger reads it from there.
- The response sets `traceparent` to `00-<trace-id>-<new span-id>-01`.
- Worker jobs (later stories) open their own scope with a new trace-id. The helper exists in 1.2.

## Logging

- One JSON object per line on stdout. The writer is a custom `LoggerService` registered as the app logger for both runnables, and Nest's own logs go through it.
- Fields: `level`, `msg`, `module` (the Nest logger context, e.g. `platform`), `correlationId` (inside a request or job scope), `time` (ISO 8601), and optional structured fields.
- Access line: one per request at `info` with `method`, `route`, `status` and `durationMs`. No headers, no query values, no bodies.
- Expected errors (typed `AppError`s and mapped Nest exceptions) are logged as the envelope that was sent, plus `status`: a 4xx as `request rejected` at `debug`, a 5xx with its `errorMessage` at `error` and the stack. Unexpected errors (returnCode 199) write their message and stack at `error`. Envelopes never carry request values: the 104 message is fixed and validation issues give path, code and a schema message. (Added 2026-11-29.)
- Request detail: every error answered with an envelope also writes `request detail` at `debug` (any environment) so a failure can be reproduced without its data. It carries `status`, `returnCode` and `request` with:
  - `method`, `route` (the pattern, as in the access line) and `params`.
  - `headers`: values only for `content-type`, `content-length`, `accept`, `user-agent`, `traceparent` and `idempotency-key`; every other header as `"[present]"`.
  - `query` and `body` as their shape: the same keys and nesting, each leaf replaced by its type (`"string(12)"`, `"number"`, `"boolean"`, `"null"`); arrays show their first 20 elements and a count of the rest; nesting stops at depth 8. No `body` when the request had none or the parser rejected it.
  - Default deny: no query or body value is ever written, whatever its key, so a new field cannot leak. Key masking still applies on top (a `password` shows as `"[REDACTED]"`, hiding even its length). Real values, if a bug ever needs them, come from the client or simulator, joined by `correlationId`.
  - (Added 2026-11-29; amended the same day after PR review: the first version logged headers and body whole, relying on key masking alone, which would have logged, for example, a withdrawal code sent under a bare `code` key.)
- Redaction: before writing, the logger replaces with `"[REDACTED]"` the value of any key that contains `authorization`, `cookie`, `password`, `token`, `secret`, `apikey`, `signature`, `payout`, `iban`, `accountnumber`, `accountholder` or `accountname`, or that is exactly `withdrawalCode`, `verificationCode`, `otp`, `otpCode` or `totp`. Keys are compared lower-cased with separators removed, so `x-api-key` and `account_number` match. Any IBAN inside a string value (compact or in groups of four, any case, passing the mod-97 check) is masked whatever key or text surrounds it. This applies at any depth, in plain objects, class instances, `Map`s, `Set`s and errors. Application and diagnostic codes stay readable: `returnCode`, `statusCode`, a bare `code` (Node `err.code`, SQLSTATE, zod issue codes) and any other `*Code` key. (Amended 2026-11-28 in Story 1.2 review: the bare-key list missed `accessToken`, `x-signature` and similar, and masked diagnostic codes. Amended 2026-11-29: secret codes are an exact list, since an `ends in Code` rule masked `returnCode` and `statusCode`; payout keys and IBAN values added for the debug request line.)
- Secrets test: a request carrying `Authorization: Bearer <t>`, an `X-Signature: <s>` header and a body `{ password: <p> }` (including one that fails validation) produces output that contains none of `<t>`, `<s>` or `<p>`.

## Health

| Route | Runnable | Behaviour |
|---|---|---|
| `GET /healthz` | api on `PORT`, worker on `HEALTH_PORT` | 200 `{ status: "ok" }` while the process runs; checks nothing |
| `GET /readyz` | both | Runs every registered check. 200 `{ status: "ready", checks: [...] }` when all pass, 503 `{ status: "not_ready", checks: [{ name, ok, error? }] }` when any fails or shutdown has begun |

- Both routes use `@RawResponse()` and need no auth.
- Checks register through a `platform` provider (name plus an async function with a timeout). 1.2 registers none. Story 1.3 adds `database`.
- The worker serves the probes from a minimal HTTP server on `HEALTH_PORT` with only these two routes.

## Shutdown (wallet-api)

- On SIGTERM: mark shutting down, so `/readyz` returns 503. Stop accepting connections, let in-flight requests finish, close idle keep-alive sockets, and exit 0. A 30 s timer forces exit 1 if draining stalls.
- The worker closes its context and probe server on SIGTERM using the existing shutdown hooks.
- Requests received before SIGTERM are never aborted by the app. Their handlers run to completion, and any transaction inside commits normally.
- Only the 30 s forced exit or a kubelet SIGKILL cuts a request. PostgreSQL then rolls back the open transaction. Because every money and status write is one `CommandExecutor` transaction (AD-12), nothing is left half-written. A request that committed but never sent its response is replayed safely through its idempotency key (AD-16).
- Test: spawn the built `dist/main.js` with valid env, start a slow request, send SIGTERM. Assert that the slow request gets its full response, a new connection is refused, `/readyz` answers 503 during the drain, and the process exits within 30 s.

## Story 1.3 handoff

Kubernetes termination: the pod is marked `Terminating`, endpoint removal starts in parallel, `preStop` runs, then SIGTERM, then SIGKILL once `terminationGracePeriodSeconds` (counted from the start) runs out. Story 1.3 must set:

| Setting | Value | Why |
|---|---|---|
| `lifecycle.preStop` | native `sleep` action, ~5 s (Kubernetes 1.36; no `sleep` binary needed in the image) | Endpoint removal runs alongside SIGTERM, so without the sleep the ingress keeps routing to a pod that refuses connections |
| `terminationGracePeriodSeconds` | 40 | Covers the `preStop` sleep, the 30 s app drain and a margin. At the default 30 the kubelet SIGKILLs before the app's own timeout |
| DB pool close order | after the HTTP server has drained: close the pool in `onApplicationShutdown` | In-flight transactions keep their connection until they finish. **Verified in Story 1.2** on Nest 12.5.1: `runShutdownSequence` runs `httpAdapter.beforeClose()` → `onModuleDestroy` → `beforeApplicationShutdown` → `httpAdapter.close()` (`httpServer.close`, which waits for in-flight requests) → `onApplicationShutdown`. `apps/wallet-api/test/shutdown.test.ts` asserts a slow request finishes before `onApplicationShutdown` runs |
| Probes | `livenessProbe` → `/healthz`, `readinessProbe` → `/readyz` (worker: on `HEALTH_PORT`) | CAP-9 |

The worker uses `Recreate` and stops mid-job on every deploy, so its jobs (later stories) must be safe to run again (outbox delivery is at-least-once).
