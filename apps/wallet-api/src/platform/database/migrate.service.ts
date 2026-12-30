import type { LoggerService } from "@nestjs/common";
import { DataSource, type QueryRunner } from "typeorm";
import type { MigrateConfig } from "../config.types.js";
import {
  createDataSourceOptions,
  type Migrations,
} from "./data-source.service.js";

/**
 * Key of the session advisory lock every migrate run holds (database-and-deploy.md
 * § migrate.js). A second run started at the same time waits for it, then
 * finds nothing pending. Fixed and arbitrary.
 */
export const MIGRATE_LOCK_KEY = 7_302_011_001;

const LOG_CONTEXT = "platform";

export interface MigrateOverrides {
  /** Replaces the compiled `dist/migrations/*.js` (tests add a failing one). */
  migrations?: Migrations;
}

export interface MigrateResult {
  /** Names of the migrations this run applied, in order. */
  applied: string[];
}

/**
 * Creates the app role (`DB_USER`) with `LOGIN` if it is missing and sets its
 * password from `DB_PASSWORD`. Safe to repeat. Runs as master.
 *
 * Postgres cannot bind parameters inside `DO`, so the password travels as a
 * bound value of `set_config(…, true)`: a transaction-local setting that dies
 * at commit, read back in the block and quoted with `format('%L')`. The role
 * name comes from the connection's `astoren.app_role` setting. No SQL text
 * carries the password, and nothing here is logged (AD-24).
 */
export async function bootstrapAppRole(
  qr: QueryRunner,
  config: Pick<MigrateConfig, "DB_PASSWORD">,
): Promise<void> {
  await qr.startTransaction();
  try {
    await qr.query(
      "SELECT set_config('astoren.bootstrap_password', $1, true)",
      [config.DB_PASSWORD],
    );
    await qr.query(`
      DO $$
      DECLARE
        app_role text := current_setting('astoren.app_role');
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = app_role) THEN
          EXECUTE format('CREATE ROLE %I LOGIN', app_role);
        END IF;
        EXECUTE format(
          'ALTER ROLE %I LOGIN PASSWORD %L',
          app_role,
          current_setting('astoren.bootstrap_password')
        );
      END
      $$`);
    await qr.commitTransaction();
  } catch (error) {
    await qr.rollbackTransaction().catch(() => undefined);
    throw error;
  }
}

/**
 * The migration process (database-and-deploy.md § migrate.js): connects as
 * master through the shared options factory, takes the advisory lock, runs
 * the role bootstrap and TypeORM's own runner, and logs one line per applied
 * migration plus a result line. Rejects on any failure, after logging only
 * the error's message (as `reason`) and `code` (a `QueryFailedError` also carries the
 * query's `parameters`, which can hold the password).
 *
 * The lock is taken before the bootstrap, so two runs started together do not
 * race on `CREATE ROLE`.
 */
export async function runMigrate(
  config: MigrateConfig,
  logger: LoggerService,
  overrides: MigrateOverrides = {},
): Promise<MigrateResult> {
  const dataSource = new DataSource(
    createDataSourceOptions(config, {
      as: "master",
      migrations: overrides.migrations,
    }),
  );
  try {
    await dataSource.initialize();
    const qr = dataSource.createQueryRunner();
    try {
      await qr.connect();
      const [{ locked }] = (await qr.query(
        `SELECT pg_try_advisory_lock(${MIGRATE_LOCK_KEY}) AS locked`,
      )) as [{ locked: boolean }];
      if (!locked) {
        logger.log("waiting for the migrate lock", {}, LOG_CONTEXT);
        await qr.query(`SELECT pg_advisory_lock(${MIGRATE_LOCK_KEY})`);
      }
      try {
        await bootstrapAppRole(qr, config);
        const migrations = await dataSource.runMigrations({
          transaction: "all",
        });
        for (const migration of migrations) {
          logger.log(
            "migration applied",
            { name: migration.name },
            LOG_CONTEXT,
          );
        }
        const applied = migrations.map((m) => m.name);
        logger.log(
          "migrate finished",
          { applied: applied.length },
          LOG_CONTEXT,
        );
        return { applied };
      } finally {
        await qr
          .query(`SELECT pg_advisory_unlock(${MIGRATE_LOCK_KEY})`)
          .catch(() => undefined);
      }
    } finally {
      await qr.release();
    }
  } catch (error) {
    logger.error("migrate failed", safeErrorFields(error), LOG_CONTEXT);
    throw error;
  } finally {
    if (dataSource.isInitialized) await dataSource.destroy();
  }
}

/**
 * Only an error's message (as `reason`: the logger owns `msg`/`message`) and
 * its `code` (SQLSTATE or Node error code), never its query or parameters.
 */
export function safeErrorFields(error: unknown): {
  reason: string;
  code?: string;
} {
  if (!(error instanceof Error)) return { reason: String(error) };
  const code = (error as { code?: unknown }).code;
  return typeof code === "string"
    ? { reason: error.message, code }
    : { reason: error.message };
}
