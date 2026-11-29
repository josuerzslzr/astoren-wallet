import type { FactoryProvider } from "@nestjs/common";
import { z } from "zod";
import { apiConfigSchema, workerConfigSchema } from "./config.schema.js";
import {
  API_CONFIG,
  WORKER_CONFIG,
  type ApiConfig,
  type WorkerConfig,
} from "./config.types.js";

/**
 * Config loading (docs/config-loading.md): a hand-rolled zod parse, exposed
 * through a DI token.
 * Each root parses `process.env` before `NestFactory` (fail fast, exit 1) and
 * imports `PlatformConfigModule`, whose provider parses the same env again
 * for injection.
 */

/** Invalid or missing config. Its message names each bad variable. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

type Env = Record<string, string | undefined>;

/** Parses `env` with `schema`, or throws a `ConfigError` listing every issue. */
export function parseConfig<S extends z.ZodType>(
  schema: S,
  env: Env,
): z.output<S> {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(`Invalid config:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const parseApiConfig = (env: Env): ApiConfig =>
  parseConfig(apiConfigSchema, env);

export const parseWorkerConfig = (env: Env): WorkerConfig =>
  parseConfig(workerConfigSchema, env);

/**
 * Runs a config parse at boot. On a `ConfigError` it writes the message to
 * stderr and exits 1, before any listener starts.
 */
export function loadConfigOrExit<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

/** Provides `API_CONFIG` (registered by `PlatformConfigModule.forApi()`). */
export const apiConfigProvider: FactoryProvider<ApiConfig> = {
  provide: API_CONFIG,
  useFactory: () => parseApiConfig(process.env),
};

/** Provides `WORKER_CONFIG` (registered by `PlatformConfigModule.forWorker()`). */
export const workerConfigProvider: FactoryProvider<WorkerConfig> = {
  provide: WORKER_CONFIG,
  useFactory: () => parseWorkerConfig(process.env),
};
