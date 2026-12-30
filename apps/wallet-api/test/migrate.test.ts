// CAP-2: the migration process against fresh databases of the test
// container. In-process through `runMigrate` (fresh, re-run, concurrent,
// failing) and spawned as `dist/migrate.js` (exit codes, output).
import type { LoggerService } from "@nestjs/common";
import path from "node:path";
import type { MigrationInterface, QueryRunner } from "typeorm";
import type { MigrateConfig } from "../src/platform/config.types.js";
import { runMigrate } from "../src/platform/database/migrate.service.js";
import { databaseInfo, uniqueName, withMaster } from "./support/database.js";
import { spawnBuilt } from "./support/processes.js";

const DIST_MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../dist/migrations/*.js",
);

/** Creates a schema, then fails: the whole run must roll back. */
class AlwaysFails9999999999999 implements MigrationInterface {
  name = "AlwaysFails9999999999999";
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("CREATE SCHEMA should_vanish");
    throw new Error("this migration always fails");
  }
  async down(): Promise<void> {}
}

const created: string[] = [];

/** An empty database and a not-yet-existing app role for it. */
async function freshTarget(): Promise<MigrateConfig> {
  const info = databaseInfo();
  const name = uniqueName("migrate");
  await withMaster((c) => c.query(`CREATE DATABASE ${name}`));
  created.push(name);
  return {
    APP_ENV: "local",
    LOG_LEVEL: "error",
    DB_HOST: info.host,
    DB_PORT: info.port,
    DB_NAME: name,
    DB_USER: uniqueName("app"),
    DB_PASSWORD: `pw-${Math.random().toString(36).slice(2)}`,
    DB_MASTER_USER: info.masterUser,
    DB_MASTER_PASSWORD: info.masterPassword,
  };
}

function fakeLogger() {
  return {
    log: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  } satisfies LoggerService;
}

/** Applied migration names in the target database. */
function recorded(config: MigrateConfig): Promise<string[]> {
  return withMaster(async (c) => {
    const { rows } = await c.query<{ name: string }>(
      "SELECT name FROM public.migrations ORDER BY id",
    );
    return rows.map((r) => r.name);
  }, config.DB_NAME);
}

/** Connects as the app role with `password`; resolves true on success. */
async function canLogin(config: MigrateConfig, password: string) {
  const info = databaseInfo();
  const { default: pg } = await import("pg");
  const client = new pg.Client({
    host: info.host,
    port: info.port,
    user: config.DB_USER,
    password,
    database: config.DB_NAME,
  });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

function envOf(config: MigrateConfig): Record<string, string> {
  return Object.fromEntries(
    Object.entries(config).map(([k, v]) => [k, String(v)]),
  );
}

afterAll(async () => {
  await withMaster(async (c) => {
    for (const name of created) {
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
  });
});

describe("runMigrate", () => {
  it("creates the app role, applies every migration and logs one line each", async () => {
    const config = await freshTarget();
    const logger = fakeLogger();
    const { applied } = await runMigrate(config, logger, {
      migrations: [DIST_MIGRATIONS],
    });
    expect(applied.length).toBeGreaterThan(0);
    expect(await recorded(config)).toEqual(applied);
    expect(await canLogin(config, config.DB_PASSWORD)).toBe(true);

    const lines = logger.log.mock.calls.map((call) => call[0] as string);
    expect(lines).toEqual([
      ...applied.map(() => "migration applied"),
      "migrate finished",
    ]);
    expect(logger.log.mock.calls.at(-1)?.[1]).toEqual({
      applied: applied.length,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("applies nothing on a second run, and resets the app password", async () => {
    const config = await freshTarget();
    await runMigrate(config, fakeLogger(), { migrations: [DIST_MIGRATIONS] });
    const before = await recorded(config);

    const rotated = { ...config, DB_PASSWORD: "rotated-password" };
    const { applied } = await runMigrate(rotated, fakeLogger(), {
      migrations: [DIST_MIGRATIONS],
    });
    expect(applied).toEqual([]);
    expect(await recorded(config)).toEqual(before);
    expect(await canLogin(config, "rotated-password")).toBe(true);
    expect(await canLogin(config, config.DB_PASSWORD)).toBe(false);
  });

  it("serialises two concurrent runs: both succeed, each migration recorded once", async () => {
    const config = await freshTarget();
    const [a, b] = await Promise.all([
      runMigrate(config, fakeLogger(), { migrations: [DIST_MIGRATIONS] }),
      runMigrate(config, fakeLogger(), { migrations: [DIST_MIGRATIONS] }),
    ]);
    const all = [...a.applied, ...b.applied];
    const names = await recorded(config);
    expect(names.length).toBeGreaterThan(0);
    expect(all.sort()).toEqual([...names].sort());
    expect(new Set(names).size).toBe(names.length);
  });

  it("rolls the whole run back when a migration fails, logging message and code only", async () => {
    const config = await freshTarget();
    await runMigrate(config, fakeLogger(), { migrations: [DIST_MIGRATIONS] });
    const before = await recorded(config);

    const logger = fakeLogger();
    await expect(
      runMigrate(config, logger, {
        migrations: [DIST_MIGRATIONS, AlwaysFails9999999999999],
      }),
    ).rejects.toThrow("this migration always fails");
    expect(await recorded(config)).toEqual(before);
    const vanished = await withMaster(
      (c) =>
        c.query("SELECT 1 FROM pg_namespace WHERE nspname = 'should_vanish'"),
      config.DB_NAME,
    );
    expect(vanished.rowCount).toBe(0);
    expect(logger.error).toHaveBeenCalledWith(
      "migrate failed",
      { reason: "this migration always fails" },
      "platform",
    );
  });

  it("rejects a failing first run without recording anything", async () => {
    const config = await freshTarget();
    await expect(
      runMigrate(config, fakeLogger(), {
        migrations: [DIST_MIGRATIONS, AlwaysFails9999999999999],
      }),
    ).rejects.toThrow();
    expect(await recorded(config)).toEqual([]);
  });
});

// Needs `dist/` (wallet-api's turbo `test` depends on its own `build`).
describe("dist/migrate.js", () => {
  it("migrates a fresh database, exits 0 and writes JSON lines without passwords", async () => {
    const config = await freshTarget();
    const run = spawnBuilt("migrate", { ...envOf(config), LOG_LEVEL: "info" });
    expect(await run.exited).toBe(0);
    const output = run.stdout() + run.stderr();
    const lines = run
      .stdout()
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.filter((l) => l.msg === "migration applied")).toHaveLength(
      (await recorded(config)).length,
    );
    expect(lines.at(-1)).toMatchObject({ msg: "migrate finished" });
    expect(output).not.toContain(config.DB_PASSWORD);
    expect(output).not.toContain(config.DB_MASTER_PASSWORD);

    const again = spawnBuilt("migrate", envOf(config));
    expect(await again.exited).toBe(0);
  }, 30_000);

  it("exits 1 naming DB_MASTER_PASSWORD when it is unset", async () => {
    const env = envOf(await freshTarget());
    delete env.DB_MASTER_PASSWORD;
    const run = spawnBuilt("migrate", env);
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toContain("DB_MASTER_PASSWORD");
    expect(run.stdout()).toBe("");
  });

  it("exits 1 on a bad master password, logging neither password", async () => {
    const config = await freshTarget();
    const wrong = "wrong-master-password";
    const run = spawnBuilt("migrate", {
      ...envOf(config),
      DB_MASTER_PASSWORD: wrong,
    });
    expect(await run.exited).toBe(1);
    const output = run.stdout() + run.stderr();
    const failed = run
      .stdout()
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l.msg === "migrate failed");
    // 28P01 invalid_password; the reason is the server's message.
    expect(failed).toMatchObject({ level: "error", code: "28P01" });
    expect(failed?.reason).toEqual(expect.any(String));
    expect(output).not.toContain(wrong);
    expect(output).not.toContain(config.DB_PASSWORD);
  }, 30_000);
});
