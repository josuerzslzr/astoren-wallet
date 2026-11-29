# Epic 1 Context: Wallet foundation: sign up, sign in, see my balances

<!-- Compiled from planning artifacts. Edit freely. Regenerate with compile-epic-context if planning docs change. -->

## Goal

A person can create a wallet (email, password, display name, email verification), sign in, see USD and EUR balance cards split into available, held and pending under a "test money" banner, and edit their display name. Seeded test users start with balances. Behind it, this epic lays the foundations every later epic stands on: the pnpm + Turborepo monorepo, the shared `contracts` and `money` packages, wallet-api's platform conventions, the ledger, identity with a local mock JWT issuer, lint-enforced module boundaries, the Testcontainers harness, the worker skeleton with reconciliation, the web shell and design system, and one deploy script onto local minikube with Helm.

## Stories

- Story 1.1: Monorepo scaffold and toolchain
- Story 1.2: API conventions: config, envelope, errors, logging and health
- Story 1.3: Database, migrations and local cluster deploy
- Story 1.4: Money basics in `packages/money`
- Story 1.5: Ledger core: accounts, journals and balance projection
- Story 1.6: Sign-in tokens, the JWT guard and user provisioning
- Story 1.7: Web app shell and design system
- Story 1.8: Sign up, verify email, sign in and sign out
- Story 1.9: See my balances on Home
- Story 1.10: Account and profile
- Story 1.11: Seeded test users and the reconciliation job

## Requirements & Constraints

- Money is exact and double-entry, the books always balance, and rounding favours the house. Amounts never use JS `number` arithmetic.
- One responsive web app, usable at phone width. The "Test money — no real value" banner is always visible, sign-in included.
- Signing up gives the person USD and EUR wallets at zero. A retried sign-up is safe: it changes nothing and returns the existing user.
- Balance APIs return only the user's own available/held/pending buckets, never house or system accounts.
- Reconciliation proves zero ledger imbalance and writes one structured result line (ok, or the mismatching accounts).
- Seeded money enters only as `seed` journals against opening equity. Seed data is local/dev only and idempotent across reruns.

## Technical Decisions

- **Stack:** Node 26 LTS, TypeScript 6.x, ESM, pnpm + Turborepo 2.11.x, NestJS 12, zod 4, decimal.js 10, eslint-plugin-boundaries 5, Vite 8 + React 19.3 + React Router 8 + TanStack Query 5 + Tailwind + shadcn/ui + lucide-react, TypeORM ≥ 1.1.3, PostgreSQL 18, Kubernetes 1.36 (minikube), Helm 4.
- **System shape:** wallet-api is one NestJS codebase with two runnables: `main.ts` (api, N instances) and `worker.ts` (singleton, `replicas: 1`, `Recreate`). Simulators are isolated NestJS apps with in-memory state. They never import wallet code, workspace packages or each other.
- **Modules:** layered controller → service → repository, one Postgres schema per module. Cross-module calls go only through exported services along the allowed graph, and only `*.service.ts`, `*.module.ts` and `*.types.ts` cross an edge. Entities and repositories never leave their module. Lint enforces this.
- **OpenAPI:** `@nestjs/swagger` reads the route's Standard Schema `schema` option directly. One zod schema both validates and documents.
- **Envelope:** success is `{returnCode: 0, body?}`, with `body` omitted when the handler returns nothing. Errors are `{returnCode, errorMessage, body?}` from one exception filter over typed domain errors. HTTP status is chosen independently of returnCode. returnCodes (1xx platform, 2xx identity, 3xx ledger …) and envelope schemas live only in `packages/contracts`. `errorMessage` is never user copy.
- **Runtime:** env config is zod-validated at boot and fails fast. A W3C traceparent-compatible correlation id is reused or created per request. Logs are JSON on stdout (`level`, `msg`, `correlationId`, `module`) and never carry tokens or secrets. `/healthz` is liveness. `/readyz` runs a registry of readiness checks (Story 1.3 adds `database`) and answers 503 with per-check results on any failure. The worker serves probes on a probe-only port. SIGTERM drains within 30 s. Charts add a ~5 s `preStop` sleep and `terminationGracePeriodSeconds: 40`, and the DB pool closes only after HTTP has drained.
- **Data:** TypeORM `synchronize: false`. Migrations are CLI-generated, reviewed and run by a Kubernetes Job, never at app startup. Each story writes only the migration for its own tables. Reference data lives in migrations, and test users come from an idempotent seed Job. Naming is `snake_case` and singular (`users` because `user` is reserved), with UUID PKs, `timestamptz` and `version bigint` on every mutable row.
- **Ledger tables:** `ledger.currency` (code, exponent: USD and EUR at 2). `ledger.account` is unique on `(owner_type, owner_id, currency, bucket)`, with `balance` + `version` on the row serving as the balance projection (confirm in 1.5). Users get `available|held|pending` with `CHECK balance >= 0`. House/system rows use `treasury`, `cash_at_partner_bank`, `opening_equity` and `rounding_revenue`, each under a fixed well-known `owner_id`. `ledger.journal` is unique on `(type, business_ref)` and append-only. `ledger.journal_line` holds a signed `amount_minor` and `balance_after`, is indexed `(account_id, id)` and is append-only.
- **Ledger behaviour:** `LedgerService` is the only writer. `lockAccounts(tx, ids)` takes one `FOR UPDATE` ordered by id. `post(tx, journal)` refuses unlocked accounts and lines that don't sum to zero per currency, and updates the projection with `version + 1` in the caller's tx. `JournalType` is a closed enum (starts with `seed`). Amounts are `bigint` minor units in code and `{amountMinor, currency}` in JSON. Rates are `numeric(18,8)` / decimal.js.
- **Identity and auth:** `identity.users` is unique on `cognito_sub` and `lower(email)`, with a non-blank `display_name`. One JWT guard checks the JWKS signature, `iss`, `token_use=access` and `client_id` in every environment, with no bypass. Failures return 401 + 1xx. Locally, a mock issuer emits Cognito-shaped access tokens from runtime-generated keys. `POST /me` inserts with `ON CONFLICT (cognito_sub) DO NOTHING` and creates the zero accounts in the same tx only when its insert won. `PATCH /me` is a single guarded statement that bumps `version`, and it is refused with a 2xx code when the user isn't provisioned. Only identity reads `sub`.
- **Reconciliation:** runs in the worker in a `REPEATABLE READ READ ONLY` transaction. It checks per-currency line sums and that each projection equals the sum of its lines.
- **Testing:** anything touching the ledger, locks or the DB runs against real PostgreSQL 18 via Testcontainers, with migrations applied and a clean DB per test. The DB is never mocked.

## UX & Interaction Patterns

- Phone-first shell: a bottom tab bar (Home · Exchange · Activity · Account) and a header with a bell placeholder under 1024 px. A left sidebar at ≥ 1024 px. Content is centred at 560 px between 768 and 1023 px. Touch targets are at least 44 px.
- Colour, radius and spacing tokens are shadcn/Tailwind CSS variables for light and dark. Fonts are Inter and JetBrains Mono, with tabular numerals for amounts. The theme (light/dark/system) is stored device-locally, with a safe default when storage is unavailable.
- Amounts are formatted only through `packages/money` helpers, read with their currency by screen readers and never coloured green or red. Error copy comes only from the single returnCode → copy table in `apps/web`.
- Auth forms share one layout. Sign-in errors never reveal which field was wrong. A 401 triggers one refresh-and-resend before falling back to Sign in, which returns the user to the same surface. The verify-email screen's final copy is an open UX handoff.
- TanStack Query holds server state, and money never updates optimistically. Only preferences such as the theme apply optimistically.

## Cross-Story Dependencies

- Epic 2 interleaves with this epic: 1.2 → 1.3, then 2.1–2.4 (walking skeleton on AWS), 2.5, then 1.4 → 1.11, each deployed to dev as it lands. Story 2.6 (real Cognito) waits for 1.6, 1.8, 1.9 and 1.11.
- 1.1 fixed the layout, toolchain, boundaries and the OpenAPI approach. 1.2's readiness registry and shutdown handoff feed 1.3's `database` check and chart settings.
- 1.3 (DB, migrations, Testcontainers, deploy script) precedes 1.5, 1.6 and 1.11. 1.4 precedes 1.5 and 1.9.
- 1.5 precedes 1.6 (provisioning creates accounts) and 1.11 (seed journals, reconciliation). 1.6's behaviour lives in `simulators/mock-jwt-issuer`, deployed as a local-only chart. 1.7 precedes 1.8–1.10.
- 1.8's auth adapter is config-selected: the mock issuer locally, with Amplify Auth v6 against Cognito behind the same interface for Epic 2.
- In dev, the 1.11 seed Job seeds only the house treasury and logs that it skipped test users until 2.6 supplies Cognito `sub` mappings. The dev DB starts empty every session, so nothing may rely on persisted data.
