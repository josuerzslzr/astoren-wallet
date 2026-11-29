import { z } from "zod";

/**
 * Infrastructure config read from env vars (AD-25, runtime-conventions.md
 * § Config). Every variable is required; there are no defaults in code.
 * Story 1.3 adds `DATABASE_URL` to the shared base.
 */

/** A TCP port given as a decimal string. */
const port = z
  .string()
  .regex(/^\d+$/, "must be an integer")
  .transform(Number)
  .pipe(z.int().min(1).max(65535));

/** Variables both runnables read. */
const sharedConfigSchema = z.object({
  APP_ENV: z.enum(["local", "dev"]),
  LOG_LEVEL: z.enum(["error", "warn", "info", "debug"]),
});

/** wallet-api (`main.ts`). */
export const apiConfigSchema = sharedConfigSchema.extend({ PORT: port });

/** wallet-worker (`worker.ts`). */
export const workerConfigSchema = sharedConfigSchema.extend({
  HEALTH_PORT: port,
});
