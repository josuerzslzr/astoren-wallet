# infra

Deploy path of every story (AD-26). Story 1.3 builds the local one; dev on AWS (Terraform, ECR, External Secrets) arrives in Epic 2 with the same charts, image and migration Job.

| Path | What |
|---|---|
| `local/compose.yaml`, `local/postgres.env.example` | PostgreSQL 18 on the host, outside the cluster, with a named volume. Copy the example to `local/postgres.env` (gitignored) and set the passwords: it is the single copy of the local credentials, read by compose and `deploy.sh` |
| `helm/wallet-api`, `helm/wallet-worker`, `helm/web` | One chart per runnable. `values.yaml` holds the shared defaults, `values-local.yaml` / `values-dev.yaml` the per-environment config (no secret value in either) |
| `k8s/migrate-job.yaml` | The migration Job (`node dist/migrate.js`), applied by `deploy.sh` before any `helm upgrade` |
| `scripts/deploy.sh` | The one deploy command |
| `terraform/` | Epic 2 |

## Local deploy

Needs Docker with Compose v2 (`docker compose`), minikube 1.38.x, Helm 4 and git, and `infra/local/postgres.env` created once from the example with both passwords set (`deploy.sh` stops with instructions while it is missing or a password is empty):

```sh
cp infra/local/postgres.env.example infra/local/postgres.env   # then set POSTGRES_PASSWORD and DB_PASSWORD
```

`kubectl` is used when on `PATH`, otherwise `minikube kubectl --`.

```sh
infra/scripts/deploy.sh local              # whole stack
infra/scripts/deploy.sh local --reset-db   # same, on an empty database
```

It runs, in order, and stops at the first failure:

1. `docker compose up -d --wait`: starts PostgreSQL when it is down, leaves a running one untouched (starting compose by hand first is the same).
2. minikube: starts it (Kubernetes v1.35.1, docker driver) if needed, enables the `ingress` addon, waits for CoreDNS and the ingress controller.
3. `docker build` of `apps/wallet-api/Dockerfile` and `apps/web/Dockerfile` on the host, tagged with `git rev-parse --short=12 HEAD` (plus `-dirty-<hash>` for a dirty tree), then `minikube image load` unless minikube already has that tag. No `latest`, no registry.
4. Namespace `astoren` and the Secrets `wallet-db-app` (`DB_USER`, `DB_PASSWORD`) and `wallet-db-master` (`DB_MASTER_USER`, `DB_MASTER_PASSWORD`), from `local/postgres.env`.
5. The Job `wallet-migrate` (old one deleted first). If it fails or takes over 5 minutes, the script prints its logs and exits 1: no `helm upgrade` runs.
6. `helm upgrade --install` of wallet-api, wallet-worker and web with `--wait`.

A second run on an unchanged clean tree rolls out nothing: same tag, same values, so the app pods stay. Only the migration Job runs again (and applies nothing).

Then:

```sh
curl http://$(minikube ip)/api/docs    # wallet-api Swagger UI
curl http://$(minikube ip)/            # web
kubectl -n astoren port-forward deploy/wallet-api 3000:3000   # keeps running; in another terminal:
curl localhost:3000/readyz
```

Ingress routes `/api` to wallet-api, which serves the prefix itself (dev's ALB cannot strip a prefix), and `/` to web. The probes `/healthz` and `/readyz` are not routed; wallet-worker has no route.

PostgreSQL survives redeploys and `minikube delete`. Pods reach it at `host.minikube.internal:5432`, host runs at `localhost:5432` (`apps/wallet-api/README.md`). Stopping it (`docker compose -f infra/local/compose.yaml stop postgres`) turns wallet-api and wallet-worker NotReady within a probe period, without restarts; starting it makes them Ready again.

The compose port publishes on all interfaces, because `host.minikube.internal` is the docker bridge gateway. `postgres.env` is gitignored, so the passwords are yours and never committed. Changing the master password there does not change an existing volume, so use `--reset-db`; the app password is reset by every migrate run. Changing `DB_USER` against an existing volume creates the new role but leaves the grants with the old one (the initial migration is already recorded), so use `--reset-db` for that too.
