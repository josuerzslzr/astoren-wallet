# Database and deploy (Story 1.3)

## Deploy flow

```mermaid
flowchart LR
  A[deploy.sh local] --> B[docker compose up -d --wait<br/>postgres:18, named volume]
  B --> C[minikube running<br/>k8s 1.35, ingress addon,<br/>CoreDNS and ingress ready]
  C --> D[docker build on host, tag git SHA<br/>minikube image load<br/>wallet-api, web]
  D --> E[apply Secrets<br/>from local defaults]
  E --> F[migration Job<br/>node dist/migrate.js]
  F -->|kubectl wait complete| G[helm upgrade --install<br/>wallet-api, wallet-worker, web]
  F -->|failed or timed out| X[exit non-zero<br/>no helm upgrade]
```

Step B is a no-op when PostgreSQL is already up and unchanged, so starting compose by hand first is equivalent. `deploy.sh local --reset-db` removes the compose volume before step B. The same compose PostgreSQL serves host runs (`pnpm start:dev` on `localhost:5432`, values in `.env.example`) and minikube pods (`host.minikube.internal:5432`). Every step is idempotent: a second run with no code change leaves the cluster and database as they were.

## Config variables

All required, no defaults in code, zod-validated at boot (AD-25). Story 1.2's `APP_ENV` and `LOG_LEVEL` stay on every runnable.

| Variable | wallet-api | wallet-worker | migrate | Meaning |
|---|---|---|---|---|
| `DB_HOST`, `DB_PORT`, `DB_NAME` | yes | yes | yes | Server and database |
| `DB_USER`, `DB_PASSWORD` | yes | yes | yes | App role. migrate uses them only to create the role and set its password |
| `DB_MASTER_USER`, `DB_MASTER_PASSWORD` | no | no | yes | Master user: bootstrap, DDL, migrations |

Locally the non-secret values are in `values-local.yaml`, and the users and passwords in a gitignored `infra/local/postgres.env` created from the committed `postgres.env.example` (amended 2026-11-30); `deploy.sh` writes them into plain Kubernetes Secrets. In dev they come from SSM through External Secrets (Story 2.3); `values-dev.yaml` carries no secret value.

## Roles and grants

| Role | Created by | Rights | Used by |
|---|---|---|---|
| Master | compose `POSTGRES_USER` locally; RDS master in dev | Owns every schema and table; runs DDL | migration Job only |
| App (`DB_USER`) | migrate.js bootstrap | `USAGE` on the ten module schemas; `SELECT, INSERT, UPDATE, DELETE` on their tables; sequence usage | wallet-api, wallet-worker |

- Bootstrap: one `DO $$ … $$` block run as master creates the app role with `LOGIN` if missing, then `ALTER ROLE … PASSWORD` from `DB_PASSWORD`. Safe to repeat. The password is a bound value, never interpolated into logged SQL and never logged (AD-24).
- Grants are migrations: the initial migration grants schema `USAGE` and sets `ALTER DEFAULT PRIVILEGES FOR ROLE <master> IN SCHEMA <each>` so tables later migrations create are DML-usable by the app role. The app role's name reaches the migration through config, not a literal.
- The app role gets no `CREATE` on any schema and no access to the TypeORM migrations table.

## migrate.js

Third entry point of the wallet-api image, beside `dist/main.js` and `dist/worker.js`. It is a one-shot process, not an HTTP server.

1. Parse config with the migrate zod schema; exit 1 naming the bad variable.
2. Connect as master through the shared DataSource options factory.
3. Run the role bootstrap.
4. `pg_advisory_lock(<fixed key>)`; a second concurrent run waits, then finds nothing pending.
5. `dataSource.runMigrations()` (TypeORM records each applied migration in its migrations table).
6. Log one line per applied migration and a final result line; unlock, close, exit 0. Any error: log it, exit 1.

## Schemas

The initial migration creates one schema per AD-3 module: `identity`, `ledger`, `exchange`, `deposits`, `withdrawals`, `transfers`, `notifications`, `history`, `partners`, `platform`. No tables.

## Helm charts

One chart per runnable under `infra/helm/`: `wallet-api`, `wallet-worker`, `web`, each with `values-local.yaml` (and an empty-of-secrets `values-dev.yaml` stub for Story 2.3). The migration Job is a manifest `deploy.sh` applies, not part of a chart release.

| Setting | wallet-api | wallet-worker | web |
|---|---|---|---|
| replicas / strategy | ≥ 1, RollingUpdate | `replicas: 1`, `strategy: Recreate` | ≥ 1, RollingUpdate |
| `livenessProbe` | `/healthz` on `PORT` | `/healthz` on `HEALTH_PORT` | static path |
| `readinessProbe` | `/readyz` on `PORT` | `/readyz` on `HEALTH_PORT` | static path |
| `lifecycle.preStop` | native `sleep` ~5 s | native `sleep` ~5 s | — |
| `terminationGracePeriodSeconds` | 40 | 40 | default |

Values and reasons are Story 1.2's handoff table in [runtime-conventions.md](../spec-story-1-2-api-conventions/runtime-conventions.md) § Story 1.3 handoff.

## Ingress

One host, path routing, mirroring dev's ALB (Story 2.4): `/api` → wallet-api, `/` → web. wallet-api serves `/api/...` itself through the Nest global prefix, because ALB rules can't strip a path prefix; there's no rewrite annotation. Probes stay unprefixed and unrouted. No CORS. wallet-worker has no route.

## Handoffs to Epic 2

- Story 2.1: Terraform generates the master and app passwords (`random_password`) into SSM parameters.
- Story 2.3: SSM parameters per variable above; the same migration Job creates the app role on each session's empty RDS. Its current wording assumes one DB user and needs updating.
- Story 2.3: same `docker build`, then push to ECR instead of `minikube image load`. If EKS nodes are Graviton, build with `--platform linux/arm64` (local minikube on the amd64 host stays amd64); GitHub's `ubuntu-24.04-arm` runners build arm64 natively in 2.7.
