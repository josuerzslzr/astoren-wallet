---
title: 'Story 1.2: API conventions: config, envelope, errors, logging and health'
type: 'feature'
created: '2026-11-28'
status: 'done'
baseline_commit: '3959add34092b016cef75cc5041e72b7fc3ba89f'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/specs/spec-story-1-2-api-conventions/SPEC.md'
  - '{project-root}/_bmad-output/specs/spec-story-1-2-api-conventions/envelope-and-errors.md'
  - '{project-root}/_bmad-output/specs/spec-story-1-2-api-conventions/runtime-conventions.md'
  - '{project-root}/_bmad-output/specs/spec-story-1-1-monorepo-scaffold/module-boundaries.md'
  - '{project-root}/docs/openapi-from-zod.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** wallet-api has ten empty modules and no shared conventions. Business endpoints from Story 1.6 on need one envelope, typed errors, traceable redacted logs and Kubernetes probes. Story 1.3's deploy needs config that is validated at boot and probes that work.

**Approach:** Build CAP-1 to CAP-11 of the canonical contract (SPEC.md plus its two companions, listed in `context`) in wallet-api's `platform` module and in `packages/contracts`. Config is spiked both ways and one approach is kept. The logger subclasses Nest 12's `ConsoleLogger` JSON mode. Probes and SIGTERM draining build on Nest 12's own shutdown sequence.

## Boundaries & Constraints

**Always:** Everything in SPEC.md § Constraints. `platform` imports no other module. Composition roots (`src/*.ts`) may import only `*.service.ts`, `*.module.ts` and `*.types.ts` of `platform` (the lint entry-point rule), so name files the roots need with those roles. Env in tests is set explicitly (vitest `test.env` or per-test), never read from `.env`.

**Decision (2026-11-28, drain probe):** On SIGTERM the listener closes at once. Nest 12's `httpServer.close()` also drops idle keep-alive sockets on Node 26, so `/readyz` cannot be reached over a new connection during the drain. The spawn test asserts that a new connection is refused and that the slow request completes. The readiness 503 is asserted in-process: set the shutdown state, then `GET /readyz` → 503 `not_ready`. This supersedes the "`/readyz` answers 503 during the drain" assertion in runtime-conventions.md § Shutdown's spawn test. Story 1.3's `preStop` sleep covers the routing gap.

**Never:** Everything in SPEC.md § Non-goals. No new runtime dependency except `@nestjs/config` (for the spike, and kept only if it wins). No `@Req()`/`@Res()` in controllers: readiness answers 503 by throwing an `HttpException` carrying the readiness body on a `@RawResponse()` route.

## I/O & Edge-Case Matrix

The canonical matrix is envelope-and-errors.md § Edge cases plus the § Shapes and returnCode tables. Additional cases:

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Valid traceparent | `00-<32hex>-<16hex>-01` | `correlationId` = that trace-id; response `traceparent` = `00-<same>-<new 16hex>-01` | N/A |
| Malformed traceparent | wrong length, non-hex, all-zero trace-id, version `ff` | new random trace-id | no error |
| Payload too large | body above the parser limit | 413, code 104 | filter |
| Forbidden | Nest `ForbiddenException` or platform `ForbiddenError` | 403, code 102 | filter |
| Readiness check hangs | check exceeds its timeout | 503, that check `{ ok: false, error: "timeout" }` | per-check timeout |
| Bad config | `PORT=abc`, `APP_ENV` unset | stderr names `PORT` / `APP_ENV`, exit 1, no listener | before `NestFactory` |

</frozen-after-approval>

## Code Map

- `apps/wallet-api/src/main.ts` -- api root. Today: `NestFactory.create`, `setupOpenApi`, `listen(PORT ?? 3000)`. Gains config parse, logger, shutdown wiring. Drop the `?? 3000` default.
- `apps/wallet-api/src/worker.ts` -- worker root. Today: app context, `enableShutdownHooks()`, keep-alive `setInterval`. Gains config parse, logger and the probe server (whose open socket replaces the `setInterval`).
- `apps/wallet-api/src/app.module.ts` -- `WALLET_MODULES`, `APP_PIPE` with a bare `StandardSchemaValidationPipe`. The pipe gains the `exceptionFactory`; the global filter and interceptor are registered here too (or in `PlatformModule` via `APP_*`, so both roots share them).
- `apps/wallet-api/src/worker.module.ts` -- reuses `WALLET_MODULES`. Probe server provider is registered only here.
- `apps/wallet-api/src/platform/platform.module.ts` + `spike.controller.ts` -- keep the spike route (`POST /spike/echo`); its tests move to the envelope.
- `apps/wallet-api/src/openapi.setup.ts` -- serves `/docs` and `/docs-json`; `SwaggerModule` routes are not Nest controller routes, so the interceptor never sees them.
- `apps/wallet-api/test/{app.e2e,app.module,openapi.setup,worker.module}.test.ts` -- existing tests. They boot `AppModule`/`WorkerModule`, so they need env once config is required. `openapi.setup.test.ts` and `app.e2e.test.ts` assert the raw `{ echoed }` body today and must expect the envelope.
- `packages/contracts/src/{index,spike.schema}.ts` -- add `return-codes.ts` and `envelope.ts`, export from `index.ts` (imports end in `.ts`).
- `eslint.config.js` -- `MODULE_DEPENDENCIES.platform = []`; entry-point rule restricts root imports of module files to public roles. Do not change.
- `turbo.json` -- `test` depends on `^build` only. The spawn test needs wallet-api's own `dist/`; add `apps/wallet-api/turbo.json` (`extends: ["//"]`) with `test.dependsOn: ["^build", "build", "//#test:tooling"]`.
- `.gitignore` -- already ignores `.env`/`.env.*` and keeps `.env.example`.
- Nest 12.5.1 facts (from `node_modules`):
  - `StandardSchemaValidationPipeOptions.exceptionFactory(issues)` gets every issue.
  - `ConsoleLogger` options `json`, `redact` (exact keys, case-insensitive, any depth, `[REDACTED]`) and `flattenParams`. Its protected `getJsonLogObject()` emits `{ level, pid, timestamp(ms), message, context, stack?, error?, params? }`: override it to emit `level, msg, module, correlationId, time` (ISO). Map Nest `log` to level `info`. `redact` has no prefix matching, so cover `payout*` in an override of the protected `redact()`.
  - Shutdown order in `NestApplicationContext.runShutdownSequence`: `httpAdapter.beforeClose()` → `onModuleDestroy` → `beforeApplicationShutdown` → `httpAdapter.close()` (`httpServer.close`, which waits for in-flight requests) → `onApplicationShutdown`. A pool closed in `onApplicationShutdown` therefore closes after the HTTP drain, which is the Story 1.3 handoff fact. Record it in runtime-conventions.md's handoff row as verified.
  - `enableShutdownHooks(signals, { useProcessExit: true })` exits 0 after shutdown. The default re-raises the signal and gives exit 143.
  - Express adapter `mapException` turns body-parser `SyntaxError` into `BadRequestException` and http-errors below 500 (413, …) into `HttpException`, each with `{ cause }`. The filter tells a 104 from other 400s by that `cause`.
  - `nest start --env-file <path>` exists.
- `@nestjs/config` 12.1.1 peers `@nestjs/common ^11 || ^12`.
- zod 4.6.7's registry silently overwrites a duplicate `.meta({ id })`, so the unique-id check must walk the contract exports itself.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contracts/src/return-codes.ts`, `envelope.ts`, `index.ts` -- `ReturnCode` (`as const`, 0 and the 1.2 1xx codes), the module range table, zod schemas with `.meta({ id })` for the success envelope (`successEnvelope(body?)` builder), the error envelope and the validation-error body -- CAP-5, CAP-11
- [x] `packages/contracts/test/envelope.test.ts`, `meta-ids.test.ts` -- schema parse cases. The id test walks every exported zod schema and fails on a duplicate id -- CAP-5, CAP-11
- [x] `apps/wallet-api/src/platform/config*` -- spike: build A (hand-rolled zod parse behind a DI token) and B (`@nestjs/config` `validate`) on the same api/worker schemas and commit both. Then delete the loser in a follow-up commit, so the comparison stays in history -- CAP-1, CAP-2
- [x] `docs/config-loading.md` -- the comparison on the five criteria, the choice and why, and the commit hash holding both versions -- CAP-2
- [x] `apps/wallet-api/.env.example`, `package.json` scripts -- every variable listed. `start`/`start:dev` load `.env` with `--env-file` and `start:prod` uses `node --env-file=.env dist/main.js` -- CAP-1
- [x] `apps/wallet-api/src/platform/` errors, `exceptionFactory`, global exception filter, success interceptor, `@RawResponse()`, `@ApiEnvelope()` -- per envelope-and-errors.md. The filter hands `@RawResponse()` routes to Nest's `BaseExceptionFilter`; the interceptor marks them on the request -- CAP-3, CAP-4, CAP-6, CAP-11
- [x] `apps/wallet-api/src/platform/` request context (`AsyncLocalStorage`, `runWithNewTrace` helper for jobs), traceparent middleware, access-log line, JSON logger -- CAP-7, CAP-8
- [x] `apps/wallet-api/src/platform/` health controller (`/healthz`, `/readyz`), readiness registry with per-check timeout, shutdown state; worker probe server on `HEALTH_PORT` (`node:http`, these two routes only, closed on shutdown) -- CAP-9
- [x] `apps/wallet-api/src/main.ts`, `worker.ts`, `app.module.ts`, `worker.module.ts` -- wire config (exit 1 on failure), logger (`bufferLogs` + `useLogger`), `enableShutdownHooks(['SIGTERM','SIGINT'], { useProcessExit: true })`, the shutdown state flip and the unref'd 30 s forced `exit(1)` timer -- CAP-1, CAP-8, CAP-10
- [x] `apps/wallet-api/turbo.json` -- test depends on own build -- CAP-10 test
- [x] `apps/wallet-api/test/` -- envelope/filter matrix, traceparent cases, secrets-not-logged test (captured stdout), readiness with a failing fake check and with a hanging one, worker probes, config failure per runnable (spawned, exit 1, stderr names the var), `shutdown.e2e.test.ts` spawning `dist/main.js`, and the existing tests updated for env and envelope -- all CAPs
- [x] `apps/wallet-api/src/platform/spike.controller.ts` -- doc comment updated (stays until 1.6) and `@ApiEnvelope` applied -- CAP-11

**Acceptance Criteria:**
- Given SPEC.md's Success signal, when it is run by hand, then each listed outcome is observed.
- Given `source ~/.nvm/nvm.sh && nvm use && pnpm turbo build lint test --force`, when it runs, then it exits 0.
- Given `pnpm why -r class-validator nestjs-zod nestjs-pino nestjs-cls`, when it runs, then none is a direct dependency.
- Given `grep -rnE 'returnCode:\s*[0-9]|ReturnCode\s*=' apps/`, when it runs, then it finds no literal or local definition outside imports from `@astoren/contracts`.

## Implementation Notes

- Squashed into one story commit. The spike state with both config options is kept as tag `spike/1-2-config-option-b`; the final commit deletes option B and `@nestjs/config`, and `docs/config-loading.md` picks A, the hand-rolled zod parse.
- Per-request scope (traceparent and access line) is registered with `app.use()` in `applyHttpConventions(app)` (`platform/http-conventions.service.ts`), not as a Nest middleware. Nest adds its body parsers before module middleware, so a Nest middleware never sees an invalid-JSON request. `main.ts` and the tests both call it.
- `ShutdownService.beforeApplicationShutdown` sweeps idle keep-alive sockets every 25 ms while the HTTP server drains. Without it, the socket of a request that finished during the drain stayed open for about 3 s.
- Nest's `UnauthorizedException` maps to 101, so a 401 is not reported as 199. The 1.6 guard keeps this code.
- `@ApiEnvelope(body?, { status, errors })` defaults to 200 for success and documents 400 and 500 as errors. A POST without `@HttpCode(200)` passes `{ status: 201 }`.
- Typed errors live in `platform/errors.types.ts`, because other modules subclass `AppError` and `*.types.ts` is a public role.
- Verification fix (orchestrator): `shutdown.e2e.test.ts` failed once in a full `turbo build lint test` run. It slept a fixed 200 ms before SIGTERM, and a connection whose headers are not yet parsed counts as idle, so `server.close()` dropped it. The test now sends `Expect: 100-continue` and signals only after the server's `100 Continue`. 8 concurrent runs passed, and 3 further full runs passed (27/27 tasks).
- Known noise: kubelet probes on wallet-api each write an access line. The 104 `errorMessage` is fixed to `"Malformed request"`, because the parser's message can quote the body (changed 2026-11-29, see Spec Change Log).

## Spec Change Log

- **2026-11-28, review pass 1 (user-approved, patched in place, no loopback).** Findings: triage #3, #4 (redaction matching) and #5 (config injectable only in root modules). Amended runtime-conventions.md § Logging: redaction now matches by substring (`authorization`, `cookie`, `password`, `token`, `secret`, `apikey`, `signature`, `payout`), plus `withdrawalCode` and any `*Code` suffix; a bare `code` is no longer masked. Decided: the parsed config is provided by a global `platform` config module, so any module can inject `API_CONFIG` / `WORKER_CONFIG`. Known-bad states avoided: `accessToken` and `x-signature` logged in clear; SQLSTATE and `err.code` logged as `[REDACTED]`; Story 1.3 unable to inject `DATABASE_URL` outside a root module. The user chose to patch in place instead of reverting. KEEP: the whole implementation; only the patch list changes code.
- **2026-11-29, post-review (user-requested).** The `*Code` suffix rule masked `returnCode` and `statusCode`, which must stay readable in logs. Amended runtime-conventions.md § Logging: secret codes are an exact key list (`withdrawalCode`, `verificationCode`, `otp`, `otpCode`, `totp`); substring rules unchanged. `logging.test.ts` asserts `returnCode`, `statusCode` and other `*Code` keys stay visible.
- **2026-11-29, post-review logging additions (user-requested).** Asked for while running the api by hand: rejected requests were invisible in the log, a 5xx `AppError` logged nothing, and there was no way to check masking by eye. Amended runtime-conventions.md § Logging and envelope-and-errors.md (104 row):
  - Expected errors (typed `AppError`s and mapped Nest exceptions) are logged as the envelope sent plus `status`: a 4xx as `request rejected` at `debug`, a 5xx at `error` with the stack. Unmapped exceptions log once, as 199 (previously also at debug).
  - A 104 always answers `errorMessage: "Malformed request"`; the status tells the kinds apart (400 invalid JSON, 413 too large). Clients no longer see the parser's detail.
  - At `debug`, in any environment, every enveloped error also writes `request detail` with `request: { method, route, params, query, headers, body }`, masked. This is the one line that carries headers, query values or bodies; the access line still carries none.
  - Redaction compares keys lower-cased without separators (`x-api-key`, `account_number`), adds the payout fragments `iban`, `accountnumber`, `accountholder` and `accountname`, and masks any IBAN (mod-97 checked) inside a string value under any key or within text.
  - Known-bad states avoided: a 502 partner `AppError` with no log line; a debug line quoting a malformed body; an IBAN under `destination` or in a free-text note logged in clear. Residual risk, accepted: values under keys the rule does not know (an email, a name under `name`) are written as they are, so each new secret or payout field must add its key.
  - Not changed: AD-24 in the architecture spine. These additions have had no review pass.
- **2026-11-29, external PR review: request detail logged headers and body whole (user-approved).** The reviewer found that `request detail` contradicted SPEC.md § Constraints ("headers and bodies are never logged whole"), which the previous entry had not amended, and relied on key masking, a deny-list. Confirmed, and worse than reported: a cash-sim redemption webhook (Epic 9) sending a withdrawal code under a bare `code` key would have been logged in clear at debug (AD-24). The user needs request data to reproduce bugs, so the agreed middle ground is to log the request's shape, not its values. Amended SPEC.md § Constraints and runtime-conventions.md § Logging:
  - `headers`: allow-listed values (`content-type`, `content-length`, `accept`, `user-agent`, `traceparent`, `idempotency-key`), others as `"[present]"`.
  - `query` and `body`: keys and nesting kept, leaves replaced by their type (`"string(12)"`, `"number"`, …); method, route and params unchanged. Supersedes the request-detail bullet of the previous entry.
  - Deferred: if a bug ever needs real values (an amount, a currency), contract schemas would mark fields safe to log, revisited with the first money route.

## Review Triage Log

Pass 1 (2026-11-28). Layers: blind-hunter (B), edge-case-hunter (E), verification-gap (V).

| # | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|
| 1 | B3, E3, E17, V-other: `@RawResponse()` is marked in the interceptor, so a guard error on a raw route gets enveloped | medium | Nest runs guards before interceptors; contradicts envelope-and-errors.md edge case. No guard exists yet; 1.6 JWT and later HMAC guards will hit it | patch |
| 2 | E2: `payout*` masking skips class instances, Map, Set, Error | medium | Probe: `log("ent", { e: new Ent() })` printed `payoutIban` in clear (AD-24) | patch |
| 3 | B1: compound key names (`accessToken`, `clientSecret`, `x-signature`, `withdrawalCode`) are not masked | medium | Probe printed `accessToken` in clear; Nest's redactor matches whole keys only. runtime-conventions.md lists bare keys | patch (user decision 2026-11-28) |
| 4 | B2: masking `code` hides `err.code` / SQLSTATE / zod codes in logs | medium | `code` is in the spec's key list; 1.3 DB errors would log `code: "[REDACTED]"` | patch (user decision 2026-11-28) |
| 5 | B6: `API_CONFIG` / `WORKER_CONFIG` only injectable in the root modules; `docs/config-loading.md` "any provider" example is wrong | medium | Providers sit in `AppModule` / `WorkerModule`, unexported, not global. 1.3 needs `DATABASE_URL` in a shared module | patch (user decision 2026-11-28) |
| 6 | B4, E5: unmapped 4xx `HttpException` → 199, logged at error with stack | low | Matches spec rule "any unmapped one becomes 199 with its own status"; business errors are typed, nothing throws these today | reject |
| 7 | V1: no test for unmapped `HttpException`, 5xx generic message, 401 → 101 | medium | Pre-verified gap: grep finds no such test; mutations pass | patch |
| 8 | B5: 400 documents generic `ErrorEnvelope`, not `ValidationErrorBody`; default error list and 200 default | low | Doc is accurate but coarse; fix adds contract schemas (surface) | reject |
| 9 | B7, E12: `start:prod` / `start:worker` exit when `.env` is missing (containers) | medium | `node --env-file` errors on a missing file; AD-25 env comes from Secrets | patch |
| 10 | B8, E13, V-other: `test:e2e` / direct vitest spawn a stale `dist/` | low | Only turbo's `test` builds first | patch |
| 11 | B9, E10: aborted request logged as status 200 | low | `res.statusCode` defaults to 200 on `close` without `finish` | patch |
| 12 | B10: unmatched route logs raw `req.path` | low | Deliberate (Design Notes); query is dropped; needed for 404 debugging | reject |
| 13 | B11: traceparent W3C deviations (version 01, flags, parent-id, `traceresponse`) | low | Format and echo are fixed by runtime-conventions.md; no tracing backend yet (OTel is a non-goal) | reject |
| 14 | B12, E9: `/readyz` body carries raw check `error.message` | medium | 1.3's DB check would expose driver errors on an unauthenticated route | patch |
| 15 | B13: `APP_ENV` required but unused | false | Required by the spec's config table (AD-25); consumers come with later stories | reject |
| 16 | B14, E6: interceptor wraps primitives / `StreamableFile` | low | No such route exists; body shapes come from contracts | reject |
| 17 | V2: access-line `route` not tested on a param route | medium | Pre-verified: replacing `routeOf` with `req.path` passes all tests | patch |
| 18 | V3: `LOG_LEVEL` reaching the runtime logger untested | medium | Pre-verified: every spawn that builds a logger uses `info` | patch |
| 19 | E1: `payout*` masking keeps an unmasked reference on a cycle | false | Probe: Nest's redactor runs first and replaced the cycle with `"[Circular]"`; `payoutIban` masked | reject |
| 20 | E4: an HttpException with a 4xx Error `cause` maps to 104 before 401/403/404 | low | Reachable only via an explicit `{ cause }`; fix is a reorder | patch |
| 21 | E7: hung readiness checks pile up across probes | low | Fix needs an abort signal on the check API | reject |
| 22 | E8: `register()` accepts invalid `timeoutMs` | low | Developer error; fix adds a guard | reject |
| 23 | E11: `EADDRINUSE` on `HEALTH_PORT` gives a raw rejection | low | The worker still exits non-zero with the error on stderr | reject |
| 24 | E14: `logging.test.ts` waits a fixed 20 ms for access lines | low | Same flake class as the shutdown sleep fixed in step 3 | patch |
| 25 | E15: `HEALTH_PORT` env not restored in `worker.module.test.ts` | false | Set in `beforeEach` before each context is created; test files are isolated | reject |
| 26 | E16: worker no longer handles SIGHUP / SIGQUIT | low | The kubelet sends SIGTERM; SIGINT is still handled | reject |


## Design Notes

- **Readiness body without `@Res()`:** `GET /readyz` returns `{ status: "ready", checks }` on success. On failure it throws `new ServiceUnavailableException({ status: "not_ready", checks })`, and on a `@RawResponse()` route the filter delegates that to `BaseExceptionFilter`, which writes the object as the body with status 503.
- **Access-log `route`:** use the matched route pattern (`req.route.path` joined with `baseUrl`) and fall back to `req.path`, never `originalUrl`, so query values never reach the log.
- **Spawn tests:** pass an explicit `env` (no `--env-file`) and capture stdout/stderr, using a free port per test.

## Verification

**Commands:**
- `source ~/.nvm/nvm.sh && nvm use && pnpm turbo build lint test --force` -- expected: exit 0
- `source ~/.nvm/nvm.sh && nvm use && pnpm --filter wallet-api test:e2e` -- expected: shutdown and spike e2e pass

**Manual checks:**
- Run SPEC.md § Success signal against `pnpm --filter wallet-api start` with a local `.env` copied from `.env.example`.
