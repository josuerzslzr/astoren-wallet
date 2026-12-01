---
id: SPEC-story-1-3-database-deploy
companions:
  - database-and-deploy.md
  - ../spec-story-1-2-api-conventions/runtime-conventions.md
  - ../spec-story-1-1-monorepo-scaffold/module-boundaries.md
  - ../spec-story-1-1-monorepo-scaffold/stack.md
  - ../../planning-artifacts/architecture/architecture-astoren-wallet-2026-11-08/ARCHITECTURE-SPINE.md
sources:
  - ../../planning-artifacts/epics/epic-1-wallet-foundation.md
---

> **Canonical contract.** This SPEC and the files in `companions:` are the complete, preservation-validated contract for what to build, test, and validate. Source documents listed in frontmatter are for traceability — consult them only if you need narrative rationale or prose color this contract intentionally omits.

# Story 1.3: Database, migrations and local cluster deploy

## Why

Stories 1.5, 1.6 and 1.11 need tables, and every story from here on ships through one deploy path (AD-26). Nothing exists yet: no database, no migrations, no images, no charts, no deploy script. This story builds that path on local minikube so it already behaves the way dev will on AWS: the database sits outside the cluster and is reached by config, a Job migrates before any pod rolls out, and the apps run with DML-only rights.

## Capabilities

- **CAP-1**
  - **intent:** A developer can generate a schema migration and commit it.
  - **success:** `migration:generate` through the TypeORM CLI and the shared DataSource writes a file into `apps/wallet-api/src/migrations/`. The committed initial migration creates the ten AD-3 schemas and the app role's grants listed in [database-and-deploy.md](database-and-deploy.md) § Roles and grants, and no tables. `synchronize` is `false` everywhere.
- **CAP-2**
  - **intent:** A one-shot migration process brings any database to the latest schema.
  - **success:** `node dist/migrate.js` against an empty database creates the app role, applies every migration and exits 0. A second run applies nothing and exits 0. Two runs started at once both exit 0 and each migration is applied once. A failing migration exits 1 and leaves the migrations table without it. A missing variable exits 1 naming it.
- **CAP-3**
  - **intent:** Local PostgreSQL 18 runs next to minikube and keeps its data.
  - **success:** `deploy.sh local` runs `docker compose up -d --wait`, which starts PostgreSQL when it is down and leaves a running one untouched; starting compose by hand first gives the same result. Pods reach it by config. Data survives a redeploy and `minikube delete`. `deploy.sh local --reset-db` starts it empty.
- **CAP-4**
  - **intent:** One command deploys the whole local stack.
  - **success:** On a machine with docker, minikube and Helm, `infra/scripts/deploy.sh local` runs the steps in [database-and-deploy.md](database-and-deploy.md) § Deploy flow and ends with all pods ready. If the migration Job fails, the script exits non-zero and no `helm upgrade` runs. A second run with no change succeeds and changes nothing.
- **CAP-5**
  - **intent:** wallet-api and web are reachable from the host through ingress.
  - **success:** After a deploy, `curl http://<minikube ip>/api/docs` reaches wallet-api's OpenAPI UI and `/` serves the web app. `/healthz` and `/readyz` are not reachable through ingress, and wallet-worker has no route.
- **CAP-6**
  - **intent:** Readiness reflects the database connection.
  - **success:** Both runnables register a `database` check with Story 1.2's readiness registry. Started while PostgreSQL is down, a runnable boots normally: `/healthz` answers 200 and `/readyz` answers 503 naming `database` as failed, without the driver's error text in the body. The same holds when PostgreSQL stops after boot. Once PostgreSQL answers, `/readyz` returns 200 without a restart.
- **CAP-7**
  - **intent:** Pods stop without cutting requests or connections short.
  - **success:** The charts carry the settings in [database-and-deploy.md](database-and-deploy.md) § Helm charts. A test shows the DB pool closes only after in-flight HTTP requests have finished.
- **CAP-8**
  - **intent:** Integration tests run against real PostgreSQL 18 with the real schema.
  - **success:** The Testcontainers harness in `apps/wallet-api/test/` starts PostgreSQL 18, runs the same bootstrap and migrations as `migrate.js`, and hands each test a clean database connected as the app role. A test proves the app role can read and write a table but cannot create one.
- **CAP-9**
  - **intent:** Each runnable has a container image built from the monorepo.
  - **success:** `deploy.sh` builds a wallet-api image whose entry points are api, worker and migrate, and a web image serving the Vite build. Both run as a non-root user.
- **CAP-10**
  - **intent:** A developer can run wallet-api and wallet-worker on the host against the same local PostgreSQL.
  - **success:** With compose up, copying `.env.example` to `.env` and running the migrate pnpm script, then `pnpm --filter wallet-api start:dev`, gives a wallet-api on `localhost` whose `/readyz` reports `database` ok, against the database minikube pods use.

## Constraints

- Apps never migrate at startup; only the migration Job runs migrations, before `helm upgrade` (AD-23).
- Apps never start, restart or wait on the database to boot. A missing database is a readiness failure, never a boot failure or a liveness failure.
- PostgreSQL stays outside the runnable Helm charts, so the same charts deploy to local and dev; only `values-local.yaml` and `values-dev.yaml` differ.
- Migrations must work with the previous release still running (add first, remove in a later release), since old pods run on the new schema during a rolling update.
- Never edit a merged migration; add a new one. TypeORM tracks names, not checksums, so edits go undetected.
- Two DB users only: master (DDL, migrations, role bootstrap; the Job only) and app (DML only; wallet-api and wallet-worker).
- Role creation and passwords never live in migrations. Grants do.
- Migrations run with TypeORM's own runner. The only additions are config validation, the role bootstrap and `pg_advisory_lock`. Migrations are never triggered over HTTP.
- One DataSource options factory in `apps/wallet-api/src/platform/database/` serves the apps, migrate, the CLI and the test harness. All migrations live in one folder, applied in timestamp order. Each migration touches only its module's schema (AD-3).
- DB config is the discrete variables in [database-and-deploy.md](database-and-deploy.md) § Config variables, not a URL, all required with no defaults in code (AD-25). The `DATABASE_URL` note in `config.schema.ts` is superseded.
- Local credentials live in a gitignored `infra/local/postgres.env` that each developer creates from the committed `postgres.env.example` (no passwords) and fills in; `deploy.sh` refuses to run while it is missing or a password is empty. (Amended 2026-11-30 at the user's request; previously fixed defaults committed for local only.) No secret value goes in `values-dev.yaml`. Passwords and SQL carrying them are never logged (AD-24).
- One Helm chart per runnable (wallet-api, wallet-worker, web). PostgreSQL gets no chart and no Kubernetes manifest.
- Pinned versions: PostgreSQL 18, Kubernetes 1.35 (minikube 1.38.x started with `--kubernetes-version=v1.35.1`; dev EKS on the same minor, AD-25), Helm 4, TypeORM ≥ 1.1.3, `@nestjs/typeorm` 12.x ([stack.md](../spec-story-1-1-monorepo-scaffold/stack.md)). The native `preStop` sleep action is on by default since Kubernetes 1.30.
- wallet-api serves its routes under the Nest global prefix `api`. `/healthz` and `/readyz` are excluded from the prefix, and ingress doesn't route them; the kubelet calls them on the pod.
- The DataSource uses `manualInitialization: true`. platform initializes it in the background with retry after boot. The `database` check fails until it is initialized, and afterwards on a failing `SELECT 1`. `@nestjs/typeorm` destroys it in `onApplicationShutdown`, after the HTTP drain (verified on 12.0.3).
- `migrationsTransactionMode: "all"`: a run is all or nothing. No migration declares its own `transaction`: TypeORM 1.1.3 refuses the whole run if one does. So no `CREATE INDEX CONCURRENTLY`.
- TypeORM's migrations table stays at its default, `public.migrations`, because the migrations create the module schemas.
- Images are built on the host (or CI runner) with `docker build`, tagged with the git SHA and never `latest`, then shipped by `minikube image load` locally and by push to ECR in dev. There is no local registry. minikube 1.39's default containerd runtime rules out `minikube docker-env`.
- Local ingress is minikube's `ingress` addon (ingress-nginx; retired upstream, acceptable for local only). Ingress resources carry no controller-specific annotations and take `ingressClassName` from values, so the same templates suit the AWS Load Balancer Controller. There is no host rule; the apps are reached at the minikube IP.
- After starting minikube, `deploy.sh` waits for CoreDNS and the ingress controller to be ready before the migration Job. A cold start refuses DNS for about a minute.
- The web image is unprivileged nginx serving the Vite build. Each test file gets a fresh database cloned from a migrated template.
- The same Job, image and code run against local PostgreSQL and dev RDS; only env values differ.

## Non-goals

- Tables: ledger (1.5), identity (1.6). The seed Job (1.11).
- Anything on AWS: Terraform, ECR push, SSM, External Secrets, `values-dev.yaml` content (Epic 2). CI workflows (2.7).
- MinIO, partner simulators, the mock JWT issuer chart (later stories).
- A separate migrator role; migration down/rollback commands; checksum validation of applied migrations.
- An HTTP or Nest endpoint for migrations.
- Gateway API, TLS on local ingress.

## Success signal

- On a fresh machine state, `infra/scripts/deploy.sh local` exits 0. `psql` as master shows the ten schemas and one row per migration. The wallet-api and wallet-worker pods are Ready, and `/readyz` (through `kubectl port-forward`) answers 200 with `database` ok. `docker compose stop postgres` turns both pods NotReady within one probe period, without restarts, and starting it makes them Ready again. `pnpm --filter wallet-api test` runs a Testcontainers test green.

## Assumptions

- `DataSource.initialize()` can be called again after a failed attempt; verify in the background-retry test.
