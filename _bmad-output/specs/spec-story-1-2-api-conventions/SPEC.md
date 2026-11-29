---
id: SPEC-story-1-2-api-conventions
companions:
  - envelope-and-errors.md
  - runtime-conventions.md
  - ../spec-story-1-1-monorepo-scaffold/module-boundaries.md
  - ../spec-story-1-1-monorepo-scaffold/stack.md
  - ../../../docs/openapi-from-zod.md
  - ../../planning-artifacts/architecture/architecture-astoren-wallet-2026-11-08/ARCHITECTURE-SPINE.md
sources:
  - ../../planning-artifacts/epics/epic-1-wallet-foundation.md
---

> **Canonical contract.** This SPEC and the files in `companions:` are the complete, preservation-validated contract for what to build, test, and validate. Source documents listed in frontmatter are for traceability — consult them only if you need narrative rationale or prose color this contract intentionally omits.

# Story 1.2: API conventions: config, envelope, errors, logging and health

## Why

wallet-api has ten empty modules and no shared conventions. Every business endpoint from Story 1.6 on returns the AD-21 envelope, throws typed errors, logs with a correlation id and runs behind Kubernetes probes. If each story invents its own version, the web client parses several error shapes and logs can't be traced. Story 1.3's deploy needs config validated at boot and working probes before it can roll anything out. This story sets the conventions once, before any business route exists.

## Capabilities

- **CAP-1**
  - **intent:** wallet-api and wallet-worker refuse to start on missing or invalid infrastructure config.
  - **success:** Starting either runnable with a required variable missing or invalid exits non-zero at boot, with a zod message naming the variable. With valid env, both start. The variables are listed in [runtime-conventions.md](runtime-conventions.md) § Config.
- **CAP-2**
  - **intent:** The team knows how config is loaded and typed: a hand-rolled zod parse or `@nestjs/config` with a zod `validate`.
  - **success:** Both approaches are built on the same variables and compared on the criteria in [runtime-conventions.md](runtime-conventions.md) § Config spike. `docs/config-loading.md` records the choice. Only the chosen one remains in the code.
- **CAP-3**
  - **intent:** Every user-facing success response has one shape.
  - **success:** A handler returning an object or array responds `{ "returnCode": 0, "body": … }`, and a handler returning nothing responds `{ "returnCode": 0 }`. HTTP status keeps Nest defaults. Routes marked `@RawResponse()` (probes, `/docs`) are not wrapped.
- **CAP-4**
  - **intent:** Every error response has one shape, built in one place.
  - **success:** A thrown typed error, a Nest HTTP exception or an unknown error each pass through the single exception filter and respond `{ returnCode, errorMessage, body? }`. The HTTP status comes from the mapping in [envelope-and-errors.md](envelope-and-errors.md). An unknown error responds 500 / 199 with a generic message, and its stack appears only in the log.
- **CAP-5**
  - **intent:** returnCodes and envelope shapes have one definition, shared by wallet-api and the web client.
  - **success:** `packages/contracts` exports `ReturnCode`, the module ranges and zod schemas for the success envelope, the error envelope and the validation-error body. No returnCode literal or envelope type is declared in `apps/`.
- **CAP-6**
  - **intent:** A payload that fails its zod schema is rejected with details the client can act on.
  - **success:** An invalid body, query or param on a route declaring `schema` responds 400 with `{ returnCode: 100, errorMessage, body: { issues: [{ path, code, message }] } }`. The spike route's 400 test asserts this shape.
- **CAP-7**
  - **intent:** Every request carries a W3C `traceparent`-compatible correlation id.
  - **success:** A request with a valid `traceparent` reuses its trace-id as `correlationId`. A request without one, or with a malformed one, gets a new trace-id. The response carries a `traceparent` header with that trace-id, and the id is readable anywhere in the request's async scope.
- **CAP-8**
  - **intent:** Every log line is structured, traceable and free of secrets.
  - **success:** Each line on stdout is one JSON object with `level`, `msg`, `correlationId` (when in a request) and `module`, in the format of [runtime-conventions.md](runtime-conventions.md) § Logging. Each request writes one access line. A test sends a bearer token, a password field and a secret header, then asserts none of their values appear in captured output.
- **CAP-9**
  - **intent:** Kubernetes can probe the liveness and readiness of each runnable.
  - **success:** `/healthz` answers 200 on wallet-api and on the worker's probe port. `/readyz` runs every registered readiness check: 200 when all pass, 503 with per-check results when any fails. A test registers a failing fake check and gets 503. With no checks registered, it answers 200.
- **CAP-10**
  - **intent:** wallet-api shuts down on SIGTERM (sent by the kubelet on rollout, scale-down, drain or eviction) without cutting off requests it already received.
  - **success:** On SIGTERM, `/readyz` answers 503 at once and new connections are refused. Requests received before the signal run to completion, and their work commits normally. The process exits 0 once drained, or is forced to exit 1 at 30 s. A test spawns the built app, starts a slow request, sends SIGTERM, and asserts that the slow request gets its full response and that the process exits within the limit. Only the forced exit or a SIGKILL cuts a request. PostgreSQL then rolls back its open transaction, because each command is one transaction (AD-12), and idempotency makes the client's retry safe (AD-16). Pod-level settings are handed to Story 1.3 in [runtime-conventions.md](runtime-conventions.md) § Story 1.3 handoff.
- **CAP-11**
  - **intent:** The OpenAPI document shows the real response shapes.
  - **success:** `@ApiEnvelope(schema)` documents a route's success envelope with the body schema inside, and the error envelope for its error statuses. A unit check fails when two contract schemas share a `.meta({ id })`.

## Constraints

- returnCodes, ranges, envelope and error-body schemas are defined only in `packages/contracts` (AD-21, AD-22). HTTP status is a transport concern and lives on wallet-api's error classes, not in contracts.
- Success responses get `returnCode` 0 only from the global interceptor. Non-zero codes come only from thrown typed errors, read by the filter.
- Validation goes only through `StandardSchemaValidationPipe` with an `exceptionFactory`. No class-validator and no nestjs-zod (AD-22).
- No new package for logging or request context: the logger is built on Nest's `LoggerService`, and request context uses Node's `AsyncLocalStorage`. The Express adapter stays, and controllers stay off `@Req()`/`@Res()`.
- Infrastructure config comes only from env vars, all required, with no defaults in code (AD-25). Local runs load `.env` with `node --env-file`. `.env.example` is committed and `.env` stays gitignored.
- Tokens, HMAC secrets, payout details and withdrawal codes are never logged (AD-24). Headers and bodies are never logged whole: the debug request line logs allow-listed header values only (others by name) and the shape of query and body, never their values (amended 2026-11-29, PR review).
- All 1.2 code lives in wallet-api's `platform` module, which depends on no other module ([module-boundaries.md](../spec-story-1-1-monorepo-scaffold/module-boundaries.md)). Both runnables share it.
- The worker serves only `/healthz` and `/readyz` on its probe port, and no other route.

## Non-goals

- The database readiness check and the "readiness reports the database connection" criterion (Story 1.3). The `LISTEN` readiness check (outbox and real-time work, AD-18).
- `DATABASE_URL` and any other DB config (Story 1.3). Helm probes, the `preStop` sleep, `terminationGracePeriodSeconds` and the DB pool close order (Story 1.3; see [runtime-conventions.md](runtime-conventions.md) § Story 1.3 handoff).
- The JWT guard and the behaviour behind code 101; 1.2 only reserves the code (Story 1.6). Idempotency codes (their story).
- WebSocket socket draining and the reconnect hint (AD-24), because no sockets exist yet.
- Removing the spike route (Story 1.6, when `/me` lands).
- CORS, helmet, rate limits, OpenTelemetry export, response-body validation against schemas.
- Codes outside 0 and 1xx.

## Success signal

- `curl` against a locally started wallet-api shows `{ "returnCode": 0, … }` on the spike route and `{ "returnCode": 100, …, "body": { "issues": [...] } }` on a bad body, with a `traceparent` header and a matching JSON log line on stdout. Unsetting `APP_ENV` makes both runnables exit at boot naming it. `/readyz` answers 200 on both runnables, and 503 during SIGTERM drain.

## Assumptions

- Required variables in 1.2 are `APP_ENV`, `LOG_LEVEL`, `PORT` (api) and `HEALTH_PORT` (worker).
- Nest's built-in JSON logger names its fields `message` and `context` (true as of Nest 11). Verify against the Nest 12 docs before deciding between subclassing `ConsoleLogger` and writing a `LoggerService` from scratch.
- Probe routes and `/docs` are not user-facing, so they return raw bodies.
- The config spike's decision note goes in `docs/config-loading.md`, mirroring `docs/openapi-from-zod.md`.
- AD-21 says success always carries `body`. The user made `body` optional on success; the spine needs a matching amendment.
