# Config loading on NestJS 12

Story 1.2 spike (CAP-2). Status: decided.

## Decision

Use **option A, a hand-rolled zod parse behind a DI token**. No `@nestjs/config`.

Both runnables parse `process.env` with their zod schema once at boot, before `NestFactory`. A bad or missing variable prints the zod issues to stderr and exits 1. The parsed, typed config is also provided to DI under `API_CONFIG` / `WORKER_CONFIG` by the global `PlatformConfigModule`, which each root imports (`forApi()` / `forWorker()`):

```ts
// main.ts
const config = loadConfigOrExit(() => parseApiConfig(process.env));
const app = await NestFactory.create(AppModule, { bufferLogs: true });
app.useLogger(new JsonLogger(config.LOG_LEVEL));
await app.listen(config.PORT);

// app.module.ts / worker.module.ts
@Module({ imports: [PlatformConfigModule.forApi(), ...WALLET_MODULES] })

// a provider in any module of the worker (the module is global)
constructor(@Inject(WORKER_CONFIG) private readonly config: WorkerConfig) {}
this.config.HEALTH_PORT; // number
```

Both versions were built on the same schemas and kept together at tag **`spike/1-2-config-option-b`** (`apps/wallet-api/src/platform/nest-config.service.ts` and `test/config-nest.test.ts` hold option B). The story 1.2 commit deleted option B.

## Options

| Option              | What it is                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A: hand-rolled      | `parseConfig(schema, env)` in `platform/config.service.ts`, called in `main.ts` / `worker.ts` and by a `FactoryProvider` for the DI token, which the global `PlatformConfigModule` exports |
| B: `@nestjs/config` | `ConfigModule.forRoot({ ignoreEnvFile: true, validate })` with the same schema inside `validate`; values read with `ConfigService<ApiConfig, true>.get("PORT", { infer: true })`           |

## Comparison

| Criterion                         | A: hand-rolled                                                                                                                                  | B: `@nestjs/config`                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typing at the call site           | `config.PORT` is `number` with no generics. The token is a symbol, so `@Inject(WORKER_CONFIG)` needs the `WorkerConfig` type written next to it | `config.get("PORT", { infer: true })` is `number` only with `ConfigService<ApiConfig, true>` on every injection and `{ infer: true }` on every call. Plain `get("PORT")` is `any`                                                                                                                                                             |
| Boot failure message              | Exactly the zod issues on stderr, nothing else, exit 1, before Nest logs a line (see below)                                                     | Validation runs when `forRoot()`'s promise resolves inside `NestFactory`. The same text arrives inside Nest's colored `ExceptionHandler` record, with a stack through `ConfigModule.loadEnv`, after a `Starting Nest application...` line. Our JSON logger isn't installed yet, because `LOG_LEVEL` is only known once `ConfigService` exists |
| Setting env in tests              | vitest `test.env`, or call `parseApiConfig({...})` with a literal object, no Nest needed                                                        | vitest `test.env` too, but every check needs a Nest context. `ignoreEnvFile: true` is needed or it silently reads `.env`. A failure path needs `abortOnError: false`, and `forRoot` assigns validated values back into `process.env`                                                                                                          |
| Worker and api sharing one schema | `sharedConfigSchema.extend(...)` per runnable in `config.schema.ts`                                                                             | Same schemas, so it's a tie. Each root still needs its own `forRoot` call                                                                                                                                                                                                                                                                     |
| Lines of glue                     | 44 code lines in `config.service.ts` plus 2 token lines. That covers parse, error, exit and both providers                                      | 25 code lines in `nest-config.service.ts`. Not counted there: the bootstrap reordering for the logger, `abortOnError`, and a new runtime dependency (`@nestjs/config` brings `dotenv`, `dotenv-expand`, `es-toolkit`)                                                                                                                         |

Boot failure, option A (`PORT=abc`, `APP_ENV` unset):

```text
$ env -i PATH=$PATH LOG_LEVEL=info PORT=abc node dist/main.js
Invalid config:
✖ Invalid option: expected one of "local"|"dev"
  → at APP_ENV
✖ must be an integer
  → at PORT
$ echo $?
1
```

## Why A

- AD-25 asks for a zod schema validated at boot that fails fast. With A that happens before `NestFactory`, so nothing else runs on bad config. B fails partway through building the module graph.
- The logger needs `LOG_LEVEL` before Nest logs anything (`bufferLogs` + `useLogger`). A has it up front. B can only read it from the app it is configuring.
- A types every field without generics or `infer` flags.
- B's main features (`.env` loading, `load` factories, variable expansion, `ConfigService` caching) are unused here. `.env` comes from `node --env-file`, and config values come only from env vars and mounted Secrets.
- The glue line counts are close. A adds no dependency, and the "no new runtime dependency" rule (Story 1.2) favours it.

## Where it lives

- Schemas: `apps/wallet-api/src/platform/config.schema.ts`. Story 1.3 added the discrete `DB_*` variables (`dbConfigSchema`, in the api and worker schemas) and `migrateConfigSchema` for `migrate.js`, which adds `DB_MASTER_USER` / `DB_MASTER_PASSWORD`. Both roots' config module also export `DATABASE_CONFIG`.
- Parse, boot exit and providers: `apps/wallet-api/src/platform/config.service.ts`. Types and tokens are in `config.types.ts`.
- DI: `apps/wallet-api/src/platform/config.module.ts`, a `@Global()` `PlatformConfigModule` whose `forApi()` / `forWorker()` provide and export `API_CONFIG` / `WORKER_CONFIG`, so providers in any module can inject them.
- Roots: `main.ts` / `worker.ts` parse before `NestFactory`, and `AppModule` / `WorkerModule` import `PlatformConfigModule.forApi()` / `.forWorker()`.
- Local env: `apps/wallet-api/.env.example`. Copy it to `.env`, which stays gitignored. `start` and `start:dev` load it with `--env-file`; `start:prod` and `start:worker` use `--env-file-if-exists`, so in a container (env from Secrets, no `.env`) they still start.
- Tests: `apps/wallet-api/test/config.test.ts`. It covers schema cases and spawns `dist/main.js` and `dist/worker.js` with bad env, expecting exit 1 and the variable named on stderr.
