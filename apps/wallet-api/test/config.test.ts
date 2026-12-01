import { Inject, Injectable, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AppModule } from "../src/app.module.js";
import { PlatformConfigModule } from "../src/platform/config.module.js";
import {
  API_CONFIG,
  type ApiConfig,
  WORKER_CONFIG,
  type WorkerConfig,
} from "../src/platform/config.types.js";
import {
  apiConfigProvider,
  ConfigError,
  parseApiConfig,
  parseMigrateConfig,
  parseWorkerConfig,
  workerConfigProvider,
} from "../src/platform/config.service.js";
import { DATABASE_CONFIG } from "../src/platform/config.types.js";
import { databaseEnv } from "./support/database.js";
import { freePort, spawnBuilt } from "./support/processes.js";

const DB_ENV = {
  DB_HOST: "db.internal",
  DB_PORT: "5432",
  DB_NAME: "astoren",
  DB_USER: "wallet_app",
  DB_PASSWORD: "app-pw",
};
const DB_PARSED = { ...DB_ENV, DB_PORT: 5432 };
const API_ENV = {
  APP_ENV: "local",
  LOG_LEVEL: "info",
  PORT: "3000",
  ...DB_ENV,
};
const WORKER_ENV = {
  APP_ENV: "dev",
  LOG_LEVEL: "debug",
  HEALTH_PORT: "9001",
  ...DB_ENV,
};
const MIGRATE_ENV = {
  APP_ENV: "local",
  LOG_LEVEL: "info",
  ...DB_ENV,
  DB_MASTER_USER: "master",
  DB_MASTER_PASSWORD: "master-pw",
};

describe("config schemas", () => {
  it("parses valid api and worker env into typed values", () => {
    expect(parseApiConfig(API_ENV)).toEqual({
      APP_ENV: "local",
      LOG_LEVEL: "info",
      PORT: 3000,
      ...DB_PARSED,
    });
    expect(parseWorkerConfig(WORKER_ENV)).toEqual({
      APP_ENV: "dev",
      LOG_LEVEL: "debug",
      HEALTH_PORT: 9001,
      ...DB_PARSED,
    });
    expect(parseMigrateConfig(MIGRATE_ENV)).toEqual({
      APP_ENV: "local",
      LOG_LEVEL: "info",
      ...DB_PARSED,
      DB_MASTER_USER: "master",
      DB_MASTER_PASSWORD: "master-pw",
    });
  });

  it("api and worker never read the master user's variables", () => {
    expect(parseApiConfig({ ...API_ENV, ...MIGRATE_ENV })).not.toHaveProperty(
      "DB_MASTER_PASSWORD",
    );
    expect(
      parseWorkerConfig({ ...WORKER_ENV, ...MIGRATE_ENV }),
    ).not.toHaveProperty("DB_MASTER_USER");
  });

  it.each([
    ["DB_HOST", { DB_HOST: undefined }],
    ["DB_HOST", { DB_HOST: "" }],
    ["DB_PORT", { DB_PORT: "x" }],
    ["DB_PORT", { DB_PORT: "70000" }],
    ["DB_NAME", { DB_NAME: undefined }],
    ["DB_USER", { DB_USER: "Wallet-App" }],
    ["DB_USER", { DB_USER: "app; DROP ROLE x" }],
    ["DB_USER", { DB_USER: "a".repeat(64) }],
    ["DB_PASSWORD", { DB_PASSWORD: "" }],
    ["DB_MASTER_USER", { DB_MASTER_USER: undefined }],
    ["DB_MASTER_PASSWORD", { DB_MASTER_PASSWORD: undefined }],
    ["DB_USER", { DB_USER: "master" }],
    ["DB_USER", { DB_USER: "postgres" }],
    ["DB_USER", { DB_USER: "pg_monitor" }],
  ])("migrate rejects bad %s with a message naming it", (variable, patch) => {
    const env: Record<string, string | undefined> = {
      ...MIGRATE_ENV,
      ...patch,
    };
    expect(() => parseMigrateConfig(env)).toThrow(new RegExp(variable));
  });

  it("drops variables the schema does not declare", () => {
    expect(parseApiConfig({ ...API_ENV, HOME: "/root" })).not.toHaveProperty(
      "HOME",
    );
  });

  it.each([
    ["PORT", { ...API_ENV, PORT: "abc" }],
    ["PORT", { ...API_ENV, PORT: "0" }],
    ["PORT", { ...API_ENV, PORT: "65536" }],
    ["PORT", { ...API_ENV, PORT: "30.5" }],
    ["PORT", { ...API_ENV, PORT: "" }],
    ["PORT", { ...DB_ENV, APP_ENV: "local", LOG_LEVEL: "info" }],
    ["APP_ENV", { ...DB_ENV, LOG_LEVEL: "info", PORT: "3000" }],
    ["APP_ENV", { ...API_ENV, APP_ENV: "prod" }],
    ["LOG_LEVEL", { ...API_ENV, LOG_LEVEL: "verbose" }],
  ])("rejects bad %s with a message naming it", (variable, env) => {
    expect(() => parseApiConfig(env)).toThrow(ConfigError);
    expect(() => parseApiConfig(env)).toThrow(new RegExp(variable));
  });

  it("names every bad variable at once", () => {
    let message = "";
    try {
      parseWorkerConfig({ HEALTH_PORT: "x" });
    } catch (error) {
      message = (error as Error).message;
    }
    for (const variable of [
      "APP_ENV",
      "LOG_LEVEL",
      "HEALTH_PORT",
      "DB_HOST",
      "DB_PASSWORD",
    ]) {
      expect(message).toContain(variable);
    }
  });

  it("worker and api share APP_ENV and LOG_LEVEL but not their ports", () => {
    expect(() => parseWorkerConfig(API_ENV)).toThrow(/HEALTH_PORT/);
    expect(() => parseApiConfig(WORKER_ENV)).toThrow(/PORT/);
  });
});

describe("config providers", () => {
  it("inject the parsed config by token", async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [apiConfigProvider, workerConfigProvider],
    }).compile();
    // vitest `test.env` sets valid values for every variable.
    expect(moduleRef.get<ApiConfig>(API_CONFIG).PORT).toBe(3000);
    expect(moduleRef.get<WorkerConfig>(WORKER_CONFIG).LOG_LEVEL).toBe("info");
  });

  it("export DATABASE_CONFIG from both roots' config module", async () => {
    for (const config of [
      PlatformConfigModule.forApi(),
      PlatformConfigModule.forWorker(),
    ]) {
      const moduleRef = await Test.createTestingModule({
        imports: [config],
      }).compile();
      expect(moduleRef.get(DATABASE_CONFIG)).toEqual({
        DB_HOST: process.env.DB_HOST,
        DB_PORT: Number(process.env.DB_PORT),
        DB_NAME: process.env.DB_NAME,
        DB_USER: process.env.DB_USER,
        DB_PASSWORD: process.env.DB_PASSWORD,
      });
    }
  });

  it("reach providers of a non-root module through the global config module", async () => {
    @Injectable()
    class ApiConsumer {
      constructor(@Inject(API_CONFIG) readonly config: ApiConfig) {}
    }
    @Module({ providers: [ApiConsumer], exports: [ApiConsumer] })
    class ApiFeatureModule {}

    @Injectable()
    class WorkerConsumer {
      constructor(@Inject(WORKER_CONFIG) readonly config: WorkerConfig) {}
    }
    @Module({ providers: [WorkerConsumer], exports: [WorkerConsumer] })
    class WorkerFeatureModule {}

    const api = await Test.createTestingModule({
      imports: [AppModule, ApiFeatureModule],
    }).compile();
    expect(api.get(ApiConsumer).config.PORT).toBe(3000);

    const worker = await Test.createTestingModule({
      imports: [PlatformConfigModule.forWorker(), WorkerFeatureModule],
    }).compile();
    expect(worker.get(WorkerConsumer).config.HEALTH_PORT).toBe(3001);
  });
});

// Needs `dist/` (wallet-api's turbo `test` depends on its own `build`).
describe.each([
  ["api", "main", API_ENV, "PORT"],
  ["worker", "worker", WORKER_ENV, "HEALTH_PORT"],
] as const)("%s boot with bad config", (_, entry, env, portVar) => {
  it(`exits 1 naming an invalid ${portVar}, before Nest starts`, async () => {
    const run = spawnBuilt(entry, {
      ...env,
      ...databaseEnv(),
      [portVar]: "abc",
    });
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toContain(portVar);
    expect(run.stdout()).toBe("");
  });

  it("exits 1 naming APP_ENV when it is unset, with no listener", async () => {
    const port = await freePort();
    const withoutAppEnv: Record<string, string> = {
      ...env,
      ...databaseEnv(),
      [portVar]: String(port),
    };
    delete withoutAppEnv.APP_ENV;
    const run = spawnBuilt(entry, withoutAppEnv);
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toContain("APP_ENV");
    expect(run.stdout()).toBe("");
    await expect(fetch(`http://127.0.0.1:${port}/healthz`)).rejects.toThrow();
  });
});
