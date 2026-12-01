import { z } from "zod";

/**
 * Infrastructure config read from env vars (AD-25, runtime-conventions.md
 * § Config, database-and-deploy.md § Config variables). Every variable is
 * required; there are no defaults in code. The database is reached through
 * discrete variables, never a URL.
 */

/** A TCP port given as a decimal string. */
const port = z
  .string()
  .regex(/^\d+$/, "must be an integer")
  .transform(Number)
  .pipe(z.int().min(1).max(65535));

/**
 * A PostgreSQL role name that needs no quoting. The app role's name reaches
 * the migrations as a session setting and SQL through `format('%I')`; the
 * pattern also keeps it safe inside the connection's `-c` option.
 */
const roleName = z
  .string()
  .regex(
    /^[a-z_][a-z0-9_]{0,62}$/,
    "must be a lower-case identifier (a-z, 0-9, _; at most 63 characters)",
  );

/** Variables both runnables read. */
const sharedConfigSchema = z.object({
  APP_ENV: z.enum(["local", "dev"]),
  LOG_LEVEL: z.enum(["error", "warn", "info", "debug"]),
});

/** The database and the app role (DML only), read by api, worker and migrate. */
export const dbConfigSchema = z.object({
  DB_HOST: z.string().min(1),
  DB_PORT: port,
  DB_NAME: z.string().min(1),
  DB_USER: roleName,
  DB_PASSWORD: z.string().min(1),
});

/** wallet-api (`main.ts`). */
export const apiConfigSchema = sharedConfigSchema
  .extend(dbConfigSchema.shape)
  .extend({ PORT: port });

/** wallet-worker (`worker.ts`). */
export const workerConfigSchema = sharedConfigSchema
  .extend(dbConfigSchema.shape)
  .extend({ HEALTH_PORT: port });

/**
 * The one-shot migration process (`migrate.ts`): the master user runs the
 * role bootstrap, DDL and migrations; `DB_USER` / `DB_PASSWORD` only name the
 * app role and set its password.
 */
export const migrateConfigSchema = sharedConfigSchema
  .extend(dbConfigSchema.shape)
  .extend({
    DB_MASTER_USER: z.string().min(1),
    DB_MASTER_PASSWORD: z.string().min(1),
  })
  // The bootstrap sets DB_USER's password: never let it name the master, the
  // bootstrap superuser or a reserved pg_* role.
  .refine(
    (c) =>
      c.DB_USER !== c.DB_MASTER_USER &&
      c.DB_USER !== "postgres" &&
      !c.DB_USER.startsWith("pg_"),
    {
      path: ["DB_USER"],
      message: "must not be DB_MASTER_USER, postgres or a pg_* role",
    },
  );
