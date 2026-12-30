import type { z } from "zod";
import type {
  apiConfigSchema,
  dbConfigSchema,
  migrateConfigSchema,
  workerConfigSchema,
} from "./config.schema.js";

/** Parsed wallet-api config. */
export type ApiConfig = z.output<typeof apiConfigSchema>;

/** Parsed wallet-worker config. */
export type WorkerConfig = z.output<typeof workerConfigSchema>;

/** Parsed config of the migration process (`migrate.ts`). */
export type MigrateConfig = z.output<typeof migrateConfigSchema>;

/** The database variables shared by every runnable (app role). */
export type DatabaseConfig = z.output<typeof dbConfigSchema>;

/** DI token of the parsed `ApiConfig`. */
export const API_CONFIG = Symbol("API_CONFIG");

/** DI token of the parsed `WorkerConfig`. */
export const WORKER_CONFIG = Symbol("WORKER_CONFIG");

/** DI token of the runnable's `DatabaseConfig`, provided by both roots' config module. */
export const DATABASE_CONFIG = Symbol("DATABASE_CONFIG");
