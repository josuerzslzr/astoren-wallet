import { Logger } from "@nestjs/common";
import { join } from "node:path";
import type { DataSourceOptions, Logger as TypeOrmLogger } from "typeorm";
import type { PostgresDataSourceOptions } from "typeorm/driver/postgres/PostgresDataSourceOptions.js";
import type { DatabaseConfig, MigrateConfig } from "../config.types.js";

const logger = new Logger("platform");

/**
 * Where the compiled migrations live: `dist/migrations/*.js`, next to
 * `dist/platform/`. One folder, applied in timestamp order (AD-23).
 */
export const DEFAULT_MIGRATIONS = [
  join(import.meta.dirname, "../../migrations/*.js"),
];

/** Compiled entities, for the master options (`migration:generate` diffs them). */
export const DEFAULT_ENTITIES = [
  join(import.meta.dirname, "../../**/*.entity.js"),
];

/** How long opening one connection may take before it counts as failed. */
export const CONNECTION_TIMEOUT_MS = 5_000;

/**
 * Client-side cap on one app-role query, initialization queries included.
 * `connectionTimeoutMillis` ends once authentication succeeds, so without it a
 * connection that goes silent afterwards (a lost peer, no RST) hangs forever.
 * Migrations (master role) are not capped; the Job's deadline bounds them.
 */
export const QUERY_TIMEOUT_MS = 10_000;

/**
 * TypeORM's own logger, silenced. `logging: false` still lets it print
 * migration failures (with the error message) and slow queries (with their
 * SQL) to the console as plain text; migrate writes its own JSON lines
 * instead, and no SQL is ever logged (AD-24).
 */
const silentTypeOrmLogger: TypeOrmLogger = {
  logQuery: () => undefined,
  logQueryError: () => undefined,
  logQuerySlow: () => undefined,
  logSchemaBuild: () => undefined,
  logMigration: () => undefined,
  log: () => undefined,
};

/** `DataSourceOptions["migrations"]`: globs, classes, or both. */
export type Migrations = NonNullable<DataSourceOptions["migrations"]>;

export type DataSourceRole =
  /** wallet-api and wallet-worker: the DML-only app role. */
  | { as: "app" }
  /** The migration Job and the TypeORM CLI: the master user (DDL). */
  | { as: "master"; migrations?: Migrations };

/**
 * The single DataSource options factory (SPEC.md § Constraints): the apps,
 * migrate, the TypeORM CLI and the test harness all build their options here.
 *
 * Never `synchronize`, never migrations at connect: only the migration Job migrates
 * (AD-23). A run of migrations is all or nothing (`"all"`). Logging is off,
 * so no SQL (the role bootstrap carries a password) reaches the log (AD-24).
 */
export function createDataSourceOptions(
  db: DatabaseConfig,
  role: { as: "app" },
): PostgresDataSourceOptions;
export function createDataSourceOptions(
  db: MigrateConfig,
  role: { as: "master"; migrations?: Migrations },
): PostgresDataSourceOptions;
export function createDataSourceOptions(
  db: DatabaseConfig | MigrateConfig,
  role: DataSourceRole,
): PostgresDataSourceOptions {
  const base: PostgresDataSourceOptions = {
    type: "postgres",
    host: db.DB_HOST,
    port: db.DB_PORT,
    database: db.DB_NAME,
    synchronize: false,
    migrationsTransactionMode: "all",
    logging: false,
    logger: silentTypeOrmLogger,
    entities: [],
    // The pool's own errors (a server restart dropping idle connections) are
    // expected while the database is away; readiness reports them.
    poolErrorHandler: (error: Error) =>
      logger.warn("database pool error", { reason: error.message }),
  };
  if (role.as === "app") {
    return {
      ...base,
      username: db.DB_USER,
      password: db.DB_PASSWORD,
      migrations: [],
      extra: {
        connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
        query_timeout: QUERY_TIMEOUT_MS,
        // TCP keepalive, so the OS eventually ends a socket whose peer is gone.
        keepAlive: true,
      },
    };
  }
  const master = db as MigrateConfig;
  return {
    ...base,
    username: master.DB_MASTER_USER,
    password: master.DB_MASTER_PASSWORD,
    entities: DEFAULT_ENTITIES,
    migrations: role.migrations ?? DEFAULT_MIGRATIONS,
    extra: {
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
      // Migrations read the app role's name from this session setting
      // (`current_setting('astoren.app_role')`); `DB_USER` is validated as a
      // plain identifier, so it is safe here.
      options: `-c astoren.app_role=${master.DB_USER}`,
    },
  };
}
