# wallet-api

The wallet backend: one NestJS 12 codebase with two runnables and a one-shot migration process, all in one image.

- **api** (`src/main.ts`): REST on `PORT`, every route under the global prefix `/api`. OpenAPI JSON at `/api/docs-json`, Swagger UI at `/api/docs`. The probes `/healthz` and `/readyz` stay unprefixed (the kubelet calls them; ingress does not route them).
- **worker** (`src/worker.ts`): an application context with no REST listener. It serves only `/healthz` and `/readyz` on `HEALTH_PORT`, and runs until SIGTERM or SIGINT.
- **migrate** (`src/migrate.ts`): connects as the master user, creates the app role if missing, applies pending migrations and exits 0, or 1 on any failure. Only the migration Job runs it, before any rollout (AD-23); the apps never migrate.

`src/<module>/` holds the ten AD-3 modules. The root `eslint.config.js` enforces which modules may import which (see the root README).

## Config

Every variable is required, and there are no defaults in code (AD-25). Each runnable parses its env at boot and exits 1, naming the bad variable, before Nest starts. See `.env.example` for the list, and `docs/config-loading.md` for why the parse is hand-rolled zod. For local runs, copy `.env.example` to `.env` (gitignored). The start scripts load it with `--env-file`. Tests never read `.env`: their env is set in the vitest configs.

## Conventions (Story 1.2, `src/platform/`)

- Success responses carry `returnCode` 0 and an optional `body`, and errors are `{ returnCode, errorMessage, body? }` (AD-21). returnCodes and envelope schemas come from `@astoren/contracts`. Throw a subclass of `AppError` (`platform/errors.types.ts`). Mark unwrapped routes with `@RawResponse()`. Document a route with `@ApiEnvelope(bodySchema)`.
- Every request gets a W3C `traceparent` correlation id, and every log line is JSON on stdout with secrets masked (AD-24). Jobs open their own scope with `runWithNewTrace()`.
- Readiness checks register with `HealthService.register({ name, check, timeoutMs })`.
- On SIGTERM the api stops accepting connections, drains in-flight requests and exits 0. A drain that takes longer than 30 s is forced to exit 1.

## Database (Story 1.3, `src/platform/database/`)

- PostgreSQL 18 through TypeORM (`@nestjs/typeorm`). One options factory (`data-source.service.ts`) serves the apps, migrate, the TypeORM CLI and the tests. `synchronize` is off everywhere.
- Two users: the master (DDL, migrations, role bootstrap; migrate only) and the app role `DB_USER` (DML only; api and worker). The app role has `USAGE` on the ten module schemas and DML on their tables through default privileges, no `CREATE` on any schema (temporary tables stay allowed through `PUBLIC`) and no access to `public.migrations`.
- The apps never wait on the database to boot. `DatabaseService` connects in the background (retry 1 s doubling to 10 s) and registers the `database` readiness check: `/readyz` answers 503 until it connects and whenever `SELECT 1` fails, and recovers without a restart.

### Running on the host

```sh
cp ../../infra/local/postgres.env.example ../../infra/local/postgres.env   # once; set both passwords
docker compose -f ../../infra/local/compose.yaml up -d --wait   # PostgreSQL 18 on localhost:5432
cp .env.example .env              # once; copy the same two passwords into DB_PASSWORD / DB_MASTER_PASSWORD
pnpm migrate                      # nest build, then dist/migrate.js with .env
pnpm start:dev                    # /readyz reports database ok
```

This is the same database the minikube pods use (`infra/README.md`).

### Migrations

- All migrations live in `src/migrations/`, applied in timestamp order, compiled to `dist/migrations/*.js`. Each touches only its own module's schema (AD-3).
- `pnpm migration:generate src/migrations/<Name>`: builds, then diffs the entities against the database in `.env` (as master) through `dist/platform/database/cli.data-source.js`. `pnpm migration:create src/migrations/<Name>` writes an empty one to fill by hand (grants, data).
- A run is all or nothing (`migrationsTransactionMode: "all"`). A migration must not declare its own `transaction` (TypeORM refuses the run), so no `CREATE INDEX CONCURRENTLY`.
- Never edit a merged migration: TypeORM tracks names, not checksums, so an edit goes unnoticed. Add a new one.
- The previous release keeps running on the new schema during a rolling update: add first (new column, table), remove in a later release.
- Role creation and passwords never go in a migration; grants do. A migration reads the app role's name with `current_setting('astoren.app_role')` and quotes it with `format('%I')`.

## Scripts

- `pnpm build`: `nest build` to `dist/`
- `pnpm start` / `start:dev`: run the api with `.env`. `start:prod` runs `node --env-file-if-exists=.env dist/main.js`, and `start:worker` / `start:migrate` run the built worker and migrate the same way (no `.env` needed in containers)
- `pnpm migrate`: build, then run `dist/migrate.js` with `.env`
- `pnpm migration:generate` / `migration:create`: see Migrations above
- `pnpm test`: Vitest unit and e2e tests, all under `test/` (`*.test.ts`, e2e as `*.e2e.test.ts`). The spawn tests run `dist/`, so turbo builds wallet-api first. Tests need Docker: a globalSetup starts PostgreSQL 18 with Testcontainers and migrates a template database with `dist/migrate.js`; each test file gets its own clone, connected as the app role
- `pnpm lint`: `tsc --noEmit`, then ESLint with the root config

## Status

Story 1.1 shipped the empty modules and the OpenAPI spike route (`POST /api/spike/echo`, see `docs/openapi-from-zod.md`). Story 1.2 added the API conventions above. Story 1.3 added the database, migrations, the image and the local deploy. The spike route stays until Story 1.6. Business behaviour arrives with each module's own story.
