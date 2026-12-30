#!/usr/bin/env bash
# Deploys the whole stack (AD-26, Story 1.3 CAP-4).
#
#   infra/scripts/deploy.sh local [--reset-db]
#
# local: compose PostgreSQL 18 on the host, then minikube:
#   1. docker compose up -d --wait (a no-op when PostgreSQL is already up)
#   2. minikube running, ingress addon on, CoreDNS and ingress ready
#   3. docker build wallet-api and web, tagged with the git SHA; minikube image load
#   4. Secrets from infra/local/postgres.env (gitignored; created from
#      postgres.env.example with your own passwords, checked before step 1)
#   5. the migration Job; on failure or timeout, exit 1 before any helm upgrade
#   6. helm upgrade --install wallet-api, wallet-worker, web, waiting for Ready
#
# --reset-db removes the compose volume first, so PostgreSQL starts empty.
# Every step is idempotent: a second run on a clean tree changes nothing.
# Requires docker, minikube and helm; kubectl is used when on PATH, otherwise
# `minikube kubectl --`. Dev (AWS) is Story 2.3.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NAMESPACE="astoren"
KUBE_CONTEXT="minikube"
K8S_VERSION="v1.35.1"
COMPOSE_FILE="$REPO_ROOT/infra/local/compose.yaml"
POSTGRES_ENV="$REPO_ROOT/infra/local/postgres.env"
HELM_DIR="$REPO_ROOT/infra/helm"
JOB_MANIFEST="$REPO_ROOT/infra/k8s/migrate-job.yaml"
MIGRATE_TIMEOUT_S=300

log() { printf '==> %s\n' "$*"; }
die() { printf 'deploy.sh: %s\n' "$*" >&2; exit 1; }

usage() {
  echo "usage: infra/scripts/deploy.sh local [--reset-db]" >&2
  exit 2
}

ENVIRONMENT=""
RESET_DB=false
for arg in "$@"; do
  case "$arg" in
    local) ENVIRONMENT="local" ;;
    --reset-db) RESET_DB=true ;;
    -h | --help) usage ;;
    *) usage ;;
  esac
done
[[ "$ENVIRONMENT" == "local" ]] || usage

for tool in docker minikube helm git; do
  command -v "$tool" >/dev/null || die "$tool is required"
done

if command -v kubectl >/dev/null; then
  KUBECTL=(kubectl --context "$KUBE_CONTEXT")
else
  KUBECTL=(minikube kubectl -- --context "$KUBE_CONTEXT")
fi
kube() { "${KUBECTL[@]}" "$@"; }
kube_ns() { "${KUBECTL[@]}" --namespace "$NAMESPACE" "$@"; }

# A top-level scalar under `env:` in a values file (`  DB_HOST: value`).
value_of() {
  local key="$1" file="$2" value
  value="$(sed -n "s/^  $key: *//p" "$file" | head -n 1 | tr -d '"')"
  [[ -n "$value" ]] || die "$key not found in $file"
  printf '%s' "$value"
}

# --- 0. Local credentials ------------------------------------------------------
# postgres.env is gitignored: each developer creates it from the example and
# chooses the passwords. Compose and the Secrets below both read it.
if [[ ! -f "$POSTGRES_ENV" ]]; then
  die "infra/local/postgres.env is missing. Create it from the example and set both passwords:
    cp infra/local/postgres.env.example infra/local/postgres.env
    # then edit POSTGRES_PASSWORD and DB_PASSWORD in infra/local/postgres.env"
fi
# shellcheck source=../local/postgres.env.example
source "$POSTGRES_ENV"
for var in POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB DB_USER DB_PASSWORD; do
  [[ -n "${!var:-}" ]] ||
    die "$var is empty in infra/local/postgres.env; set it (see infra/local/postgres.env.example)"
done

# --- 1. PostgreSQL (compose) --------------------------------------------------
compose() { docker compose --file "$COMPOSE_FILE" "$@"; }
if [[ "$RESET_DB" == true ]]; then
  log "removing the local PostgreSQL volume (--reset-db)"
  compose down --volumes
fi
log "starting PostgreSQL 18 (compose)"
compose up --detach --wait

# --- 2. minikube ---------------------------------------------------------------
if ! minikube status --format '{{.Host}} {{.APIServer}}' 2>/dev/null | grep -q '^Running Running$'; then
  log "starting minikube (Kubernetes $K8S_VERSION)"
  minikube start --driver=docker --kubernetes-version="$K8S_VERSION"
fi
if ! minikube addons list --output json | grep -q '"ingress":{"Profile":"[^"]*","Status":"enabled"}'; then
  log "enabling the ingress addon"
  minikube addons enable ingress
fi
# A cold cluster refuses DNS for about a minute: wait before the Job runs.
log "waiting for CoreDNS and the ingress controller"
kube --namespace kube-system rollout status deployment/coredns --timeout=300s
kube --namespace ingress-nginx rollout status deployment/ingress-nginx-controller --timeout=300s

# --- 3. Images -----------------------------------------------------------------
cd "$REPO_ROOT"
TAG="$(git rev-parse --short=12 HEAD)"
if [[ -n "$(git status --porcelain)" ]]; then
  # A dirty tree gets a content hash too, so a changed tree never reuses a
  # tag (and a stale image). Idempotency is promised for a clean tree.
  DIRTY_HASH="$(
    {
      git diff HEAD --binary
      git ls-files --others --exclude-standard -z | xargs -0 -r sha256sum
    } | sha256sum | cut -c1-8
  )"
  TAG="$TAG-dirty-$DIRTY_HASH"
fi
log "image tag $TAG"

image_loaded() {
  minikube image ls 2>/dev/null | grep -Fxq "docker.io/library/$1:$2"
}
for image in wallet-api web; do
  log "building $image:$TAG"
  docker build --file "apps/$image/Dockerfile" --tag "$image:$TAG" .
  if image_loaded "$image" "$TAG"; then
    log "$image:$TAG already in minikube"
  else
    log "loading $image:$TAG into minikube"
    minikube image load "$image:$TAG"
  fi
done

# --- 4. Namespace and Secrets ----------------------------------------------------
log "applying namespace $NAMESPACE and Secrets"
kube create namespace "$NAMESPACE" --dry-run=client --output yaml | kube apply --filename -

# The credentials were sourced and checked in step 0.
SECRETS_DIR="$(mktemp -d)"
trap 'rm -rf "$SECRETS_DIR"' EXIT
printf 'DB_USER=%s\nDB_PASSWORD=%s\n' "$DB_USER" "$DB_PASSWORD" >"$SECRETS_DIR/app.env"
printf 'DB_MASTER_USER=%s\nDB_MASTER_PASSWORD=%s\n' "$POSTGRES_USER" "$POSTGRES_PASSWORD" >"$SECRETS_DIR/master.env"
# Values go through files, never the command line (AD-24).
kube_ns create secret generic wallet-db-app --from-env-file="$SECRETS_DIR/app.env" \
  --dry-run=client --output yaml | kube_ns apply --filename -
kube_ns create secret generic wallet-db-master --from-env-file="$SECRETS_DIR/master.env" \
  --dry-run=client --output yaml | kube_ns apply --filename -

# --- 5. Migration Job --------------------------------------------------------------
API_VALUES="$HELM_DIR/wallet-api/values-local.yaml"
DB_HOST_VALUE="$(value_of DB_HOST "$API_VALUES")"

# `rollout status` above can pass on the Deployment's status from before a
# restart, while CoreDNS does not answer yet (the Job then fails with
# EAI_AGAIN). Prove that a pod resolves the database host before the Job runs,
# with the wallet-api image already in minikube (nothing to pull).
log "waiting for in-cluster DNS to resolve $DB_HOST_VALUE"
dns_deadline=$((SECONDS + 120))
until kube_ns run wallet-dns-check --rm --quiet --attach --restart=Never \
  --image="wallet-api:$TAG" --image-pull-policy=IfNotPresent --command -- \
  node -e "require('node:dns').lookup(process.argv[1], (e) => process.exit(e ? 1 : 0))" \
  "$DB_HOST_VALUE" >/dev/null 2>&1; do
  # A leftover pod from an interrupted check would block the next `run`.
  kube_ns delete pod wallet-dns-check --ignore-not-found --wait=true >/dev/null 2>&1 || true
  ((SECONDS < dns_deadline)) || die "in-cluster DNS does not resolve $DB_HOST_VALUE; is CoreDNS running?"
  sleep 2
done

log "running the migration Job"
kube_ns delete job wallet-migrate --ignore-not-found --wait=true
sed \
  -e "s|__IMAGE__|wallet-api:$TAG|" \
  -e "s|__APP_ENV__|$(value_of APP_ENV "$API_VALUES")|" \
  -e "s|__LOG_LEVEL__|$(value_of LOG_LEVEL "$API_VALUES")|" \
  -e "s|__DB_HOST__|$DB_HOST_VALUE|" \
  -e "s|__DB_PORT__|$(value_of DB_PORT "$API_VALUES")|" \
  -e "s|__DB_NAME__|$(value_of DB_NAME "$API_VALUES")|" \
  "$JOB_MANIFEST" | kube_ns apply --filename -

# `kubectl wait` cannot wait for "complete or failed": poll both.
deadline=$((SECONDS + MIGRATE_TIMEOUT_S))
while :; do
  # A transient API error must not end the script before the deadline.
  status="$(kube_ns get job wallet-migrate --request-timeout=10s \
    --output 'jsonpath={.status.succeeded}/{.status.failed}' || true)"
  [[ "$status" == 1/* ]] && break
  if [[ "$status" == */1 ]] || ((SECONDS >= deadline)); then
    echo "deploy.sh: the migration Job failed or timed out; nothing was upgraded. Its logs:" >&2
    kube_ns logs job/wallet-migrate --all-containers >&2 || true
    exit 1
  fi
  sleep 2
done
log "migrations applied"

# --- 6. Releases ---------------------------------------------------------------------
for chart in wallet-api wallet-worker web; do
  log "helm upgrade --install $chart"
  helm upgrade --install "$chart" "$HELM_DIR/$chart" \
    --kube-context "$KUBE_CONTEXT" \
    --namespace "$NAMESPACE" \
    --values "$HELM_DIR/$chart/values-local.yaml" \
    --set-string image.tag="$TAG" \
    --wait --timeout 5m
done

log "deployed: http://$(minikube ip)/ (web), http://$(minikube ip)/api/docs (wallet-api)"
