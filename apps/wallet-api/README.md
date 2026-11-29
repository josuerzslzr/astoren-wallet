# wallet-api

The wallet backend: one NestJS 12 codebase with two runnables.

- **api** (`src/main.ts`): REST on `PORT`. OpenAPI JSON at `/docs-json`, Swagger UI at `/docs`, probes at `/healthz` and `/readyz`.
- **worker** (`src/worker.ts`): an application context with no REST listener. It serves only `/healthz` and `/readyz` on `HEALTH_PORT`, and runs until SIGTERM or SIGINT.

`src/<module>/` holds the ten AD-3 modules. The root `eslint.config.js` enforces which modules may import which (see the root README).

## Config

Every variable is required, and there are no defaults in code (AD-25). Each runnable parses its env at boot and exits 1, naming the bad variable, before Nest starts. See `.env.example` for the list, and `docs/config-loading.md` for why the parse is hand-rolled zod. For local runs, copy `.env.example` to `.env` (gitignored). The start scripts load it with `--env-file`. Tests never read `.env`: their env is set in the vitest configs.

## Conventions (Story 1.2, `src/platform/`)

- Success responses carry `returnCode` 0 and an optional `body`, and errors are `{ returnCode, errorMessage, body? }` (AD-21). returnCodes and envelope schemas come from `@astoren/contracts`. Throw a subclass of `AppError` (`platform/errors.types.ts`). Mark unwrapped routes with `@RawResponse()`. Document a route with `@ApiEnvelope(bodySchema)`.
- Every request gets a W3C `traceparent` correlation id, and every log line is JSON on stdout with secrets masked (AD-24). Jobs open their own scope with `runWithNewTrace()`.
- Readiness checks register with `HealthService.register({ name, check, timeoutMs })`.
- On SIGTERM the api stops accepting connections, drains in-flight requests and exits 0. A drain that takes longer than 30 s is forced to exit 1.

## Scripts

- `pnpm build`: `nest build` to `dist/`
- `pnpm start` / `start:dev`: run the api with `.env`. `start:prod` runs `node --env-file-if-exists=.env dist/main.js`, and `start:worker` runs the built worker the same way (no `.env` needed in containers)
- `pnpm test`: Vitest unit and e2e tests, all under `test/` (`*.test.ts`, e2e as `*.e2e.test.ts`). The spawn tests run `dist/`, so turbo builds wallet-api first
- `pnpm lint`: `tsc --noEmit`, then ESLint with the root config

## Status

Story 1.1 shipped the empty modules and the OpenAPI spike route (`POST /spike/echo`, see `docs/openapi-from-zod.md`). Story 1.2 added the API conventions above. The spike route stays until Story 1.6. Business behaviour arrives with each module's own story.
