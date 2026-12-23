---
title: 'Story 1.3: Database, migrations and local cluster deploy'
type: 'feature'
created: '2026-11-29'
status: 'done'
baseline_revision: '5eb557ec7f4226e3d28f487fe65a6aff8b08247e'
review_loop_iteration: 0
followup_review_recommended: true
context:
  - '{project-root}/_bmad-output/specs/spec-story-1-3-database-deploy/SPEC.md'
  - '{project-root}/_bmad-output/specs/spec-story-1-3-database-deploy/database-and-deploy.md'
  - '{project-root}/_bmad-output/specs/spec-story-1-2-api-conventions/runtime-conventions.md'
warnings: ['oversized']
deferred:
  - summary: >-
      No automated check renders the Helm charts, the migrate Job manifest or deploy.sh; probe, ingress and pin settings are verified only by manual deploys.
    evidence: |-
      Verification-gap layer (pre-verified): no helm/deploy.sh/migrate-job reference in tooling/, package scripts or tests, and no CI. Changing a probe path or ingress.path keeps turbo test green. Manual deploys were run in this story (two deploys, ingress curls, compose stop/start). Fits a tooling/ helm-template test when CI lands (Story 2.7).
    location: >-
      infra/helm/, infra/k8s/migrate-job.yaml, infra/scripts/deploy.sh
    severity: medium
  - summary: >-
      The TypeORM CLI data source behind pnpm migration:generate is never exercised by any test.
    evidence: |-
      Verification-gap layer (pre-verified): nothing in test/ imports cli.data-source or runs migration:generate. The master options now carry an entity glob, but the first story with an entity (1.5) is the first real run.
    location: >-
      apps/wallet-api/src/platform/database/cli.data-source.ts
    severity: low
  - summary: >-
      A black-holed database (packets dropped, no RST) may strand pool clients on hung queries, so readiness could stay 503 after the database returns.
    evidence: |-
      Unverified. Blind hunter and edge-case hunter: the app pool sets only connectionTimeoutMillis, no query_timeout, keepAlive or statement_timeout; the readiness check times out at 2 s but its SELECT 1 keeps its client. To settle: a proxy mode that accepts and drops traffic after connect, then count pool clients and readiness recovery time.
    location: >-
      apps/wallet-api/src/platform/database/data-source.service.ts
    severity: medium (unverified)
---

<intent-contract>

## Intent

**Problem:** No database, migrations, images, charts or deploy script exist, yet Stories 1.5, 1.6 and 1.11 need tables and every later story ships through one deploy path (AD-26).

**Approach:** Build CAP-1 to CAP-10 of the canonical contract (SPEC.md plus `database-and-deploy.md`, listed in `context`): TypeORM through `@nestjs/typeorm` in `platform`, a `migrate.js` one-shot entry point, a Testcontainers harness, two images, three Helm charts and `infra/scripts/deploy.sh local` onto the already-running minikube next to a compose PostgreSQL 18.

## Boundaries & Constraints

**Always:** Everything in SPEC.md § Constraints and § Non-goals. Composition roots (`src/*.ts`, `migrate.ts` included) import only `*.service.ts`, `*.module.ts`, `*.types.ts` of `platform`. Tests set env explicitly and never read `.env`. Passwords and SQL carrying them are never logged; TypeORM `logging` is off and migrate logs only an error's `message` and `code` (a `QueryFailedError` carries `parameters`).

**Decisions (planning, 2026-11-29):**
- Initial migration is written with `migration:create` and filled by hand: there are no entities yet and TypeORM never generates schemas or grants. The `migration:generate` script exists for later stories (CAP-1).
- Local credentials live once in `infra/local/postgres.env`: compose reads it through `env_file`, and `deploy.sh` sources it to write the Secrets. `values-local.yaml` carries the non-secret `DB_HOST`/`DB_PORT`/`DB_NAME`. This keeps one copy of the local defaults instead of three.
- The app role reaches migrations as the session setting `astoren.app_role`, set by migrate's master connection (`extra.options = "-c astoren.app_role=<DB_USER>"`). Migrations read `current_setting('astoren.app_role')` and use `format('%I')`. `DB_USER` must match `^[a-z_][a-z0-9_]{0,62}$`.
- The bootstrap password is passed with `set_config('astoren.bootstrap_password', $1, true)` inside one transaction, and the `DO` block `EXECUTE`s `format('ALTER ROLE %I LOGIN PASSWORD %L', …)`. Postgres can't bind parameters inside `DO`, and the setting dies at commit.
- `kubectl` is optional: `deploy.sh` uses `kubectl` when it is on `PATH`, otherwise `minikube kubectl --`.
- The compose port publishes on all interfaces, because `host.minikube.internal` is the docker bridge gateway. The local creds are fixed and documented as local-only.

**Never:** No `synchronize`, no `migrationsRun`, no migrate at app start or over HTTP. No `class-validator`, no new runtime dependency beyond `typeorm`, `@nestjs/typeorm` and `pg` (dev: `@types/pg`, `testcontainers`, `@testcontainers/postgresql`). No mock of the database. No `latest` image tag, no local registry, no Postgres chart or manifest. Don't touch `eslint.config.js` boundaries.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Fresh migrate | empty DB, valid env | role created, all migrations applied, one log line each + result line, exit 0 | — |
| Re-run | DB at latest | nothing applied, exit 0 | — |
| Concurrent runs | two `runMigrate` at once | both succeed, each migration recorded once | `pg_advisory_lock` serialises |
| Failing migration | last migration throws | exit 1 / rejects; migrations table unchanged (`"all"` mode) | log message + code only |
| Missing var | `DB_MASTER_PASSWORD` unset | stderr names it, exit 1 | `loadConfigOrExit` |
| DB down at boot | api / worker start, no Postgres | boots; `/healthz` 200; `/readyz` 503 `{name:"database",ok:false,error:"failed"}` | background init retries, warn log |
| DB comes back / drops | toggled after boot | `/readyz` flips 200 / 503 without restart | pool reconnects |
| Shutdown mid-init | close while init in flight | no leaked pool, no retry after close | init awaited, then destroyed |

</intent-contract>

## Code Map

- `apps/wallet-api/src/platform/config.schema.ts` -- add a shared `dbConfigSchema` (`DB_HOST`, `DB_PORT` via `port`, `DB_NAME`, `DB_USER` identifier regex, `DB_PASSWORD` non-empty) to api and worker schemas, plus `migrateConfigSchema` (+ `DB_MASTER_USER`, `DB_MASTER_PASSWORD`). Replace the `DATABASE_URL` comment.
- `apps/wallet-api/src/platform/config.{service,types,module}.ts` -- `parseMigrateConfig`; a `DATABASE_CONFIG` token exported by both `forApi()` and `forWorker()` (derived from the parsed runnable config).
- `apps/wallet-api/src/platform/platform.module.ts` -- imports `TypeOrmModule.forRootAsync({ inject: [DATABASE_CONFIG], useFactory })` with app-role options and `manualInitialization: true`, and provides `DatabaseService`. `HealthService` lives here, so no extra module avoids a cycle.
- `apps/wallet-api/src/platform/database/data-source.service.ts` (new) -- `createDataSourceOptions(db, { as: "app" | "master", migrations? })`: the single options factory (postgres, `synchronize:false`, `migrationsTransactionMode:"all"`, `logging:false`, migrations default `join(import.meta.dirname, "../../migrations/*.js")`, `extra.connectionTimeoutMillis`).
- `apps/wallet-api/src/platform/database/database.service.ts` (new) -- background `initialize()` with capped backoff after `onApplicationBootstrap`, registers `database` readiness (`!isInitialized` → fail, else `SELECT 1`), stops retrying in `beforeApplicationShutdown`, awaits any in-flight init in `onApplicationShutdown` and destroys if initialized (the `@nestjs/typeorm` core module's own `onApplicationShutdown` only destroys an initialized DataSource; `node_modules/@nestjs/typeorm/dist/typeorm-core.module.js:120`).
- `apps/wallet-api/src/platform/database/migrate.service.ts` (new) -- `bootstrapAppRole(qr, config)` and `runMigrate(config, logger, overrides?)` per database-and-deploy.md § migrate.js. `overrides.migrations` lets tests add a failing migration.
- `apps/wallet-api/src/platform/database/cli.data-source.ts` (new) -- default-exports a `DataSource` (master, `.env`) for the TypeORM CLI, run on `dist/`.
- `apps/wallet-api/src/migrate.ts` (new) -- root: `loadConfigOrExit(parseMigrateConfig)`, `JsonLogger`, `runMigrate`, `process.exit(0|1)`.
- `apps/wallet-api/src/migrations/<ts>-InitialSchemas.ts` (new) -- ten schemas, `GRANT USAGE` and `ALTER DEFAULT PRIVILEGES FOR ROLE current_user` (DML on tables, `USAGE` on sequences) to the app role. `down` reverses it.
- `apps/wallet-api/src/platform/http-conventions.service.ts` -- `app.setGlobalPrefix("api", { exclude: ["healthz", "readyz"] })`. `openapi.setup.ts` serves `api/docs`.
- `apps/wallet-api/test/support/` -- `database.global.ts` (globalSetup: `PostgreSqlContainer("postgres:18")`, template DB `wallet_template` migrated by spawning `dist/migrate.js`, `provide`), `database.setup.ts` (setupFile: clones `TEMPLATE wallet_template` per file, sets `process.env.DB_*`, drops it in `afterAll`), `database.ts` (master/app clients, a toggleable TCP proxy for down/up). `http-app.ts`: wait for the DB unless told otherwise. `processes.ts`: `spawnBuilt` accepts `"migrate"`.
- `apps/wallet-api/test/{health,openapi.setup,app.e2e,logging,worker.module,app.module,config}.test.ts` -- existing assertions change: `/api` prefix, `/api/docs-json`, `database` in `/readyz` checks, `DB_*` in config tests.
- `apps/wallet-api/vitest.config*.ts` -- placeholder `DB_*` in `test.env`, `globalSetup`, `setupFiles`, `hookTimeout` for the container.
- `apps/wallet-api/package.json` -- `migrate`, `migration:generate`, `migration:create`, `start:migrate` scripts. `.env.example` gets the `DB_*` variables (localhost).
- `apps/wallet-api/Dockerfile`, `apps/web/Dockerfile`, `apps/web/nginx.conf`, `.dockerignore` (new) -- `node:26-trixie-slim` multi-stage with `pnpm deploy`, `USER node`; `nginxinc/nginx-unprivileged:1.30-alpine` on 8080 with SPA fallback.
- `infra/local/compose.yaml`, `infra/local/postgres.env` (new) -- `postgres:18`, fixed project name `astoren`, named volume, healthcheck, `5432:5432`.
- `infra/helm/{wallet-api,wallet-worker,web}/` (new) -- Chart, values, `values-local.yaml`, `values-dev.yaml` stub, deployment/service/ingress per database-and-deploy.md § Helm charts and § Ingress. `ingressClassName` comes from values.
- `infra/k8s/migrate-job.yaml` (new) -- Job `wallet-migrate`, `backoffLimit: 0`, image placeholder, `envFrom` both Secrets.
- `infra/scripts/deploy.sh` (new) -- the flow in database-and-deploy.md § Deploy flow; `--reset-db`; namespace `astoren`; skips `minikube image load` when the tag is already present.
- Environment facts: minikube v1.38.1 (docker driver, k8s v1.35.1, ingress addon on) is running; Helm v4.2.3; `kubectl` v1.35.3 at `~/.local/bin`; no `psql` on `PATH`; docker 29.10.

## Tasks & Acceptance

**Execution:**
- [x] `apps/wallet-api/package.json` -- deps installed (done in planning), scripts added -- CAP-1, CAP-2, CAP-10
- [x] `apps/wallet-api/src/platform/config*` -- DB and migrate schemas, `DATABASE_CONFIG` -- CAP-2, AD-25
- [x] `apps/wallet-api/src/platform/database/*`, `platform.module.ts` -- options factory, `DatabaseService`, migrate service, CLI data source -- CAP-1, CAP-2, CAP-6, CAP-7
- [x] `apps/wallet-api/src/migrate.ts`, `src/migrations/*-InitialSchemas.ts` -- CAP-1, CAP-2
- [x] `apps/wallet-api/src/platform/http-conventions.service.ts`, `src/openapi.setup.ts` -- `/api` prefix, `api/docs` -- CAP-5
- [x] `apps/wallet-api/test/support/*`, `vitest.config*.ts` -- Testcontainers harness -- CAP-8
- [x] `apps/wallet-api/test/database.test.ts` (new) -- app role DML yes, `CREATE TABLE` no, `public.migrations` no; ten schemas -- CAP-1, CAP-8
- [x] `apps/wallet-api/test/migrate.test.ts` (new) -- fresh, re-run, concurrent, failing (table unchanged), spawned missing-var exit 1, password absent from output -- CAP-2
- [x] `apps/wallet-api/test/database-readiness.test.ts` (new) -- api and worker boot with DB down → healthz 200, readyz 503 `database` failed with no driver text; up → 200; down after boot → 503; re-`initialize()` after failure works; close during init leaks nothing -- CAP-6
- [x] `apps/wallet-api/test/shutdown.test.ts` -- in-flight request holding a DB query finishes before the DataSource is destroyed -- CAP-7
- [x] existing tests -- updated for prefix, readiness and config -- regression
- [x] `apps/wallet-api/Dockerfile`, `apps/web/Dockerfile`, `apps/web/nginx.conf`, `.dockerignore` -- CAP-9
- [x] `infra/local/*`, `infra/helm/*`, `infra/k8s/migrate-job.yaml`, `infra/scripts/deploy.sh` -- CAP-3, CAP-4, CAP-5, CAP-7
- [x] `apps/wallet-api/README.md` (or `infra/README.md`) -- host run (CAP-10), deploy, `--reset-db`, migration workflow (never edit merged migrations, add-then-remove)

**Acceptance Criteria:**
- Given `source ~/.nvm/nvm.sh && nvm use && pnpm turbo build lint test --force`, when it runs, then it exits 0, with Testcontainers tests among them.
- Given SPEC.md § Success signal, when `infra/scripts/deploy.sh local` runs on this machine, then it exits 0, pods are Ready, `curl http://$(minikube ip)/api/docs` answers 200, `/` serves web, `/healthz` via ingress does not reach wallet-api, and a second run exits 0 with no new pod.
- Given compose is stopped after deploy, when one probe period passes, then wallet-api and wallet-worker are NotReady with 0 restarts, and Ready again after `docker compose start`.
- Given the migration Job fails (bad master password), when `deploy.sh local` runs, then it exits non-zero before any `helm upgrade`.
- Given `grep -rn "synchronize: true\|migrationsRun" apps/`, when run, then nothing matches.

## Spec Change Log

- **2026-11-30, after the run (user-requested): local credentials leave git.** Supersedes the planning decision "Local credentials live once in `infra/local/postgres.env`" as a committed file. Amended SPEC.md § Constraints and database-and-deploy.md § Config variables.
  - What changed: `infra/local/postgres.env` is gitignored, and only `postgres.env.example` (users, database name, empty passwords) is committed. `deploy.sh` checks the file first: if it is missing it prints the `cp` command, and it stops if any of `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DB_USER` or `DB_PASSWORD` is empty. `apps/wallet-api/.env.example` ships empty `DB_PASSWORD` / `DB_MASTER_PASSWORD`.
  - Known-bad state avoided: known passwords in a public repo for a database that publishes 5432 on all interfaces.
  - KEEP: one file is still the single copy of the local credentials, read by compose (`env_file`) and `deploy.sh`.
- **2026-11-30, after the run: deploy.sh waits for in-cluster DNS.** Right after a reboot, `rollout status deployment/coredns` passed on stale status and the migration Job failed with `EAI_AGAIN host.minikube.internal`. Before the Job, `deploy.sh` now runs a short-lived pod from the wallet-api image that resolves `DB_HOST`, retrying for up to 120 s.

## Review Triage Log

### 2026-11-29 — Review pass
- verdicts: 36 findings — high 0, medium 4, low 21, false 7, maybe-false 4
- findings:
  - `[low]` `[reject]` B1 ALB needs group.name / target-type annotations — dev ingress is out of scope (SPEC § Non-goals: anything on AWS); IngressClassParams can carry the group, so templates may stay annotation-free; Story 2.4 decides.
  - `[maybe-false]` `[reject]` B2 no TLS options for RDS — dev is out of scope; node-postgres reads `PGSSLMODE` from env when `ssl` is unset, so Story 2.3 can likely enable it by env only; settle by a dev deploy. If-true grade low for this story.
  - `[maybe-false]` `[defer]` B3 no pool max / statement or query timeout — grouped with E1; deferred as medium (unverified).
  - `[low]` `[reject]` B4 password rotation does not restart pods — local creds are fixed and dev rotation is not a flow yet; fix needs a checksum annotation or restart logic (added complexity).
  - `[low]` `[patch]` B5 `migration:generate` sees no entities (`entities: []`) — master options now use `DEFAULT_ENTITIES` (`../../**/*.entity.js`).
  - `[low]` `[patch]` B6 app role keeps TEMP/CONNECT via PUBLIC; README claimed "no CREATE anywhere" — README and migration comment reworded to "no `CREATE` on any schema (temporary tables allowed through PUBLIC)".
  - `[low]` `[reject]` B7 default privileges tied to `current_user` — matches database-and-deploy.md (`FOR ROLE <master>`); one master per environment.
  - `[false]` `[reject]` B8 "all or nothing" untrue because bootstrap commits first — the claim is about migrations (`migrationsTransactionMode: "all"`), which holds; committing the configured password is intended.
  - `[low]` `[patch]` B9 advisory lock waits silently — grouped with E4: `pg_try_advisory_lock` first, logs `waiting for the migrate lock`, then blocks.
  - `[low]` `[reject]` B10 timed-out Job keeps running — the Job's `activeDeadlineSeconds: 300` matches the script timeout and kills it; the run is one transaction, so a kill rolls back.
  - `[low]` `[reject]` B11 DB coordinates duplicated, sed parsing fragile — grouped with E8; `value_of` dies on a missing key; a yq/helm-template reader adds tooling for an unlikely edit.
  - `[low]` `[reject]` B12 no resources, token automount, web readOnlyRootFilesystem — hardening beyond the SPEC; local only for now.
  - `[false]` `[reject]` B13 every test file needs Docker and its own database — intended: SPEC § Constraints ("Each test file gets a fresh database cloned from a migrated template"), AD-27.
  - `[low]` `[patch]` B14 container not stopped when template migrate fails — grouped with E10: try/catch stops the container and rethrows.
  - `[false]` `[reject]` B15 404 access lines log raw paths — unchanged behaviour since Story 1.2 (triage #12, rejected there); only the prefix is now included, query still dropped.
  - `[medium]` `[patch]` V1 connect timeout never shown to bound a stalled attempt — added "a connect attempt that never gets an answer" to database-readiness.test.ts (asserts a retry after `CONNECTION_TIMEOUT_MS + RETRY_FIRST_DELAY_MS`).
  - `[medium]` `[defer]` V2 charts, Job manifest and deploy.sh have no automated check — needs helm in the test toolchain and CI (Story 2.7); manual deploys ran in this story.
  - `[low]` `[defer]` V3 CLI data source unchecked — developer tooling; first exercised by Story 1.5.
  - `[low]` `[reject]` V4 unknown paths outside `/api` get Express's HTML 404, not the envelope — ingress routes only `/api` to wallet-api, so only reachable on the pod port; a fix means a custom not-found handler outside the prefix.
  - `[maybe-false]` `[defer]` E1 black-holed DB strands pool clients on hung `SELECT 1` — deferred medium (unverified); settle with a proxy mode that drops traffic after connect.
  - `[low]` `[reject]` E2 `onApplicationShutdown` awaits an init whose afterConnect queries stall — needs a stall after a successful connect during shutdown; the 30 s forced exit bounds it.
  - `[medium]` `[patch]` E3 `DB_USER` equal to master / `postgres` / `pg_*` lets the bootstrap overwrite that role's password — `migrateConfigSchema` refine on `DB_USER`, three config.test.ts rows.
  - `[low]` `[patch]` E4 lock wait without diagnosis — grouped with B9 (same fix).
  - `[low]` `[reject]` E5 `destroy()` throwing after success exits 1 — unlikely; swallowing destroy errors would hide real failures.
  - `[low]` `[patch]` E6 pool errors in migrate print Nest's plain-text line — `Logger.overrideLogger(logger)` in migrate.ts.
  - `[low]` `[reject]` E7 rotated password with unchanged tag leaves pods on the old one — grouped with B4.
  - `[low]` `[reject]` E8 sed breaks on trailing comments or `|`/`&` — grouped with B11.
  - `[low]` `[patch]` E9 transient kubectl error in the Job poll exits without logs under `set -e` — `|| true` inside the command substitution.
  - `[low]` `[patch]` E10 container lingers on setup failure — grouped with B14.
  - `[low]` `[patch]` E11 TEMP via PUBLIC contradicts "no CREATE" — grouped with B6.
  - `[false]` `[reject]` I1 CLI generate never exercised — same subject as V3 (deferred); descriptive, no defect of its own.
  - `[maybe-false]` `[reject]` I2 cluster-level behaviour only manually checked — covered by V2's deferral; the manual checks were run this story (deploy twice, curls, compose stop/start).
  - `[low]` `[reject]` I3 deploy.sh doesn't check a running cluster's Kubernetes minor or Helm major — this machine is on v1.35.1 / Helm 4.2.3; a version guard adds branches for an unlikely mismatch.
  - `[false]` `[reject]` I4 chart termination settings untested — present in templates (verified in the diff); test coverage is V2.
  - `[false]` `[reject]` I5 clean database per file, not per test — SPEC § Constraints says per file.
  - `[false]` `[reject]` I6 scope beyond the epic text (`/api` prefix, roles, `--reset-db`) — required by the canonical SPEC (CAP-5, § Roles and grants, CAP-3).

## Auto Run Result

**Summary:** Story 1.3 delivered CAP-1 to CAP-10:
- **Database in the apps:** TypeORM through `@nestjs/typeorm` in `platform`, from one options factory. The connection opens in the background with retry, with a `database` readiness check. The pool closes after the HTTP drain.
- **Migrations:** `dist/migrate.js` bootstraps the app role and runs migrations under an advisory lock, as one transaction. The hand-written initial migration creates the ten schemas and the grants.
- **API surface:** the `/api` global prefix, with Swagger at `/api/docs`.
- **Tests:** a Testcontainers PostgreSQL 18 harness with a template database cloned per test file.
- **Deploy:** two non-root images, three Helm charts, the migration Job manifest, a compose PostgreSQL 18, and `infra/scripts/deploy.sh local [--reset-db]`.

**Files changed:**
- `apps/wallet-api/src/platform/config.{schema,service,types,module}.ts`: the `DB_*` and migrate schemas (with the `DB_USER` refine) and the `DATABASE_CONFIG` token.
- `apps/wallet-api/src/platform/database/{data-source,database,migrate}.service.ts`, `cli.data-source.ts`: the options factory, background connect and readiness, migrate, and the CLI data source.
- `apps/wallet-api/src/platform/platform.module.ts`: `TypeOrmModule.forRootAsync` with `manualInitialization`, plus `DatabaseService`.
- `apps/wallet-api/src/migrate.ts`, `src/migrations/1795986589827-InitialSchemas.ts`: the migrate entry point and the initial migration.
- `apps/wallet-api/src/platform/http-conventions.service.ts`, `src/openapi.setup.ts`: the `/api` prefix, `routeOf` for not-found routes, and `api/docs`.
- `apps/wallet-api/test/{database,migrate,database-readiness}.test.ts` and `test/support/database{,.global,.setup}.ts`: the new tests and the harness. Existing tests were updated for the prefix, readiness and config.
- `apps/wallet-api/vitest.config*.ts`, `package.json`, `.env.example`, `README.md`: globalSetup and setupFiles, the scripts, the `DB_*` variables, and the docs.
- `apps/wallet-api/Dockerfile`, `apps/web/Dockerfile`, `apps/web/nginx.conf`, `.dockerignore`: the images.
- `infra/local/{compose.yaml,postgres.env}`, `infra/helm/{wallet-api,wallet-worker,web}/`, `infra/k8s/migrate-job.yaml`, `infra/scripts/deploy.sh`, `infra/README.md`: the local deploy.
- `README.md`, `docs/config-loading.md`, `docs/openapi-from-zod.md`, `.prettierignore`: path and config notes, and Helm templates added to the Prettier ignore list.

**Review findings:** 36 in total.
- **Patched:** 9 findings in 8 fixes (2 medium: V1, E3; the rest low).
- **Deferred:** 3 entries, covering 4 findings: V2, V3, and B3 with E1 (unverified).
- **Rejected:** 23, each with its reason in the triage log above.

**Follow-up review:** recommended (`true`). Two medium entries were patched (V1, E3). The specific risk still unverified is how the retry loop behaves against a database that silently drops traffic after the connection is open. The new test only covers an attempt stalled before connect.

**Verification:**
- `pnpm turbo build lint test --force`: exit 0 before and after the patches. 27 of 27 tasks; wallet-api ran 152 tests before the patches and 156 after.
- `infra/scripts/deploy.sh local`: exit 0. The second run left the same three pods.
- After the patches, the redeploy exited 0 and migrate logged `applied: 0`.
- `curl http://$(minikube ip)/api/docs` and `/` answer 200.
- Through ingress, `/healthz` and `/readyz` are answered by web (`text/html`, no `traceparent`), not by wallet-api.
- `docker compose stop postgres`: wallet-api and wallet-worker went NotReady with 0 restarts, and Ready again after `start`.

**Residual risks:**
- Dev on AWS still needs TLS (`PGSSLMODE`) and ALB ingress grouping (Stories 2.3 and 2.4).
- Old minikube image tags pile up after deploys from a dirty tree.
- Every wallet-api test now needs Docker.
- The user's own `apps/wallet-api/.env` lacks the `DB_*` variables until they are copied from `.env.example`.
- **Not committed:** the workflow's finalize step commits, but CLAUDE.md says to leave changes uncommitted unless the user asks. The user was asked and has not answered, so the run stops with the working tree dirty.

## Design Notes

- **Retry loop:** first attempt at bootstrap, then delays 1 s doubling to 10 s max, timer `unref()`'d. Each failure warns `database connection failed` with `{ attempt, reason: err.message }` only. TypeORM 1.1.3 `DataSource.initialize()` leaves `isInitialized` false on failure; whether it can be called again is SPEC § Assumptions, verified by a test.
- **Down/up in tests:** a `net.Server` proxy in front of the container: "down" destroys every socket (open ones included), "up" pipes to the container. Testcontainers remaps ports on restart, so stopping the container won't do.
- **Migration Job wait:** `kubectl wait` can't wait for "complete or failed", so poll `.status.succeeded` / `.status.failed` with a timeout. On failure, print the Job logs and exit 1.
- **Image tag:** `git rev-parse --short=12 HEAD`, with `-dirty` added when the tree is dirty. Idempotency is promised only for a clean tree.

## Verification

**Commands:**
- `source ~/.nvm/nvm.sh && nvm use && pnpm turbo build lint test --force` -- expected: exit 0
- `infra/scripts/deploy.sh local` twice -- expected: exit 0 both times; second run leaves pod names unchanged
- `curl -s -o /dev/null -w '%{http_code}' http://$(minikube ip)/api/docs` -- expected: 200

**Manual checks:**
- `docker compose -f infra/local/compose.yaml stop postgres` → both pods NotReady, RESTARTS 0; `start` → Ready.
